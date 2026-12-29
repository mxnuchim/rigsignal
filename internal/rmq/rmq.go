// Package rmq declares the RabbitMQ topology and publishes with confirms.
package rmq

import (
	"bytes"
	"context"
	"log"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"

	"rigsignal/internal/msg"
)

// Declare creates the exchange and queues. It is safe to repeat. Queue limits
// are in bytes, because a message can hold one reading or a hundred.
func Declare(ch *amqp.Channel, maxStorage, maxDetect int) error {
	if err := ch.ExchangeDeclare(msg.Exchange, "direct", true, false, false, false, nil); err != nil {
		return err
	}
	queues := []struct {
		name string
		keys []string
		args amqp.Table
	}{
		{msg.QueueStorage, []string{msg.KeyReading}, amqp.Table{
			"x-queue-type": "quorum", "x-max-length-bytes": maxStorage, "x-overflow": "reject-publish",
			// The writer isolates bad rows itself. A redelivery limit would
			// throw away good data after repeated writer crashes.
			"x-delivery-limit": -1}},
		{msg.QueueDetect, []string{msg.KeyReading, msg.KeyStatus}, amqp.Table{
			"x-max-length-bytes": maxDetect, "x-overflow": "drop-head"}},
		{msg.QueueDead, []string{msg.KeyDead}, amqp.Table{"x-queue-type": "quorum", "x-delivery-limit": -1}},
	}
	for _, q := range queues {
		if _, err := ch.QueueDeclare(q.name, true, false, false, false, q.args); err != nil {
			return err
		}
		for _, k := range q.keys {
			if err := ch.QueueBind(q.name, k, msg.Exchange, false, nil); err != nil {
				return err
			}
		}
	}
	return nil
}

// Default queue limits, about 2,000,000 and 200,000 readings.
const (
	StorageBytes = 400_000_000
	DetectBytes  = 40_000_000
)

// Item is one message and what to do once it is safe.
type Item struct {
	Key     string
	Body    []byte
	Headers amqp.Table
	N       int // readings inside, for counting
	OnSafe  func()
}

func count(items []Item) (n int) {
	for _, it := range items {
		n += max(1, it.N)
	}
	return n
}

// Pack joins up to size readings into one message, one JSON object per line.
// RabbitMQ's cost is per message, not per byte. Order is kept: anything that is
// not a reading first sends what was collected. A partly filled message waits
// at most linger.
func Pack(in <-chan Item, out chan<- Item, size int, linger time.Duration) {
	var group []Item
	timer := time.NewTimer(linger)
	flush := func() {
		if len(group) == 0 {
			return
		}
		items := group
		bodies := make([][]byte, len(items))
		for i := range items {
			bodies[i] = items[i].Body
		}
		out <- Item{Key: msg.KeyReading, Body: bytes.Join(bodies, []byte{'\n'}), N: len(items), OnSafe: func() {
			for _, it := range items {
				it.OnSafe()
			}
		}}
		group = nil
	}
	defer close(out)
	for {
		select {
		case it, ok := <-in:
			if !ok {
				flush()
				return
			}
			if it.Key != msg.KeyReading {
				flush()
				out <- it
				continue
			}
			if len(group) == 0 {
				timer.Reset(linger)
			}
			if group = append(group, it); len(group) >= size {
				flush()
			}
		case <-timer.C:
			flush()
		}
	}
}

type Publisher struct {
	URL                   string
	MaxStorage, MaxDetect int
	Unsafe                bool // no confirms: only for the control run of the loss test
	OnRetry               func(n int)
	OnUp                  func(up bool)
}

type sent struct {
	item Item
	dc   *amqp.DeferredConfirmation
}

// Run publishes items until in is closed. Anything not confirmed when a
// connection dies is published again on the next one.
func (p *Publisher) Run(ctx context.Context, in <-chan Item) {
	var retry []Item
	backoff := 200 * time.Millisecond
	for {
		began := time.Now()
		left, done, err := p.session(in, retry)
		p.OnUp(false)
		retry = left
		if done && (len(retry) == 0 || ctx.Err() != nil) {
			return
		}
		if len(retry) > 0 {
			p.OnRetry(count(retry))
		}
		if time.Since(began) > 10*time.Second {
			backoff = 200 * time.Millisecond
		}
		log.Printf("rabbitmq: %v; %d unconfirmed kept, retry in %s", err, len(retry), backoff)
		time.Sleep(backoff)
		backoff = min(backoff*2, 5*time.Second)
	}
}

func (p *Publisher) session(in <-chan Item, retry []Item) (left []Item, done bool, err error) {
	conn, err := amqp.DialConfig(p.URL, amqp.Config{Heartbeat: 5 * time.Second, Dial: amqp.DefaultDial(5 * time.Second)})
	if err != nil {
		return retry, false, err
	}
	defer conn.Close()
	ch, err := conn.Channel()
	if err != nil {
		return retry, false, err
	}
	if err := Declare(ch, p.MaxStorage, p.MaxDetect); err != nil {
		return retry, false, err
	}
	if !p.Unsafe {
		if err := ch.Confirm(false); err != nil {
			return retry, false, err
		}
	}
	closed := conn.NotifyClose(make(chan *amqp.Error, 1))
	chClosed := ch.NotifyClose(make(chan *amqp.Error, 1))
	p.OnUp(true)

	pending := make(chan sent, 20000)
	failed := make(chan []Item, 1)
	nacked := make(chan Item, 20000) // queue full: try again later
	go func() {
		var bad []Item
		for s := range pending {
			<-s.dc.Done() // also fires, as a nack, when the channel closes
			if s.dc.Acked() {
				s.item.OnSafe()
			} else if conn.IsClosed() || ch.IsClosed() {
				bad = append(bad, s.item)
			} else {
				select {
				case nacked <- s.item:
				default:
					bad = append(bad, s.item)
				}
			}
		}
		failed <- bad
	}()
	finish := func(extra ...Item) []Item {
		close(pending)
		conn.Close()
		out := append(<-failed, extra...)
		for {
			select {
			case it := <-nacked:
				out = append(out, it)
			default:
				return out
			}
		}
	}
	send := func(it Item) error {
		m := amqp.Publishing{ContentType: "application/json", Body: it.Body, Headers: it.Headers, DeliveryMode: amqp.Persistent}
		if p.Unsafe {
			m.DeliveryMode = amqp.Transient
			it.OnSafe() // claims safety without any evidence
			return ch.Publish(msg.Exchange, it.Key, false, false, m)
		}
		dc, err := ch.PublishWithDeferredConfirm(msg.Exchange, it.Key, false, false, m)
		if err != nil {
			return err
		}
		pending <- sent{it, dc}
		return nil
	}
	for i, it := range retry {
		if err := send(it); err != nil {
			return finish(retry[i:]...), false, err
		}
	}
	for {
		select {
		case it, ok := <-in:
			if !ok {
				if !p.Unsafe {
					for len(pending) > 0 && !conn.IsClosed() {
						time.Sleep(20 * time.Millisecond)
					}
					ch.Close() // waits for outstanding work, then resolves the rest
				}
				return finish(), true, nil
			}
			if err := send(it); err != nil {
				return finish(it), false, err
			}
		case it := <-nacked:
			p.OnRetry(max(1, it.N))
			time.Sleep(5 * time.Millisecond) // slow down: the storage queue is full
			if err := send(it); err != nil {
				return finish(it), false, err
			}
		case e := <-closed:
			return finish(), false, e
		case e := <-chClosed:
			return finish(), false, e
		}
	}
}
