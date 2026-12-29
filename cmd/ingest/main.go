// Command ingest reads MQTT, checks each reading and publishes it to RabbitMQ.
// An MQTT message is acknowledged only after RabbitMQ has confirmed it.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	mqtt "github.com/eclipse/paho.mqtt.golang"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	amqp "github.com/rabbitmq/amqp091-go"

	"rigsignal/internal/dedupe"
	"rigsignal/internal/env"
	"rigsignal/internal/msg"
	"rigsignal/internal/rmq"
)

var (
	mReceived = promauto.NewCounter(prometheus.CounterOpts{Name: "ingest_received_total", Help: "MQTT data messages received."})
	mSafe     = promauto.NewCounter(prometheus.CounterOpts{Name: "ingest_confirmed_total", Help: "Readings confirmed by RabbitMQ."})
	mDup      = promauto.NewCounter(prometheus.CounterOpts{Name: "ingest_duplicates_total", Help: "Readings removed as duplicates."})
	mReject   = promauto.NewCounterVec(prometheus.CounterOpts{Name: "ingest_rejected_total", Help: "Messages that could not be parsed."}, []string{"why"})
	mQuality  = promauto.NewCounterVec(prometheus.CounterOpts{Name: "ingest_quality_total", Help: "Readings by quality."}, []string{"quality"})
	mLate     = promauto.NewCounter(prometheus.CounterOpts{Name: "ingest_late_total", Help: "Readings more than 10 s old."})
	mRetry    = promauto.NewCounter(prometheus.CounterOpts{Name: "ingest_publish_retries_total", Help: "Readings published again after a nack or lost connection."})
	mWaiting  = promauto.NewGauge(prometheus.GaugeOpts{Name: "ingest_unconfirmed", Help: "Readings held in memory awaiting a confirm."})
	mBacklog  = promauto.NewGauge(prometheus.GaugeOpts{Name: "ingest_backlog", Help: "MQTT messages received but not yet checked."})
	mConfirm  = promauto.NewHistogram(prometheus.HistogramOpts{Name: "ingest_confirm_seconds", Help: "Time from publish to RabbitMQ confirm.", Buckets: prometheus.ExponentialBuckets(0.001, 2, 16)})
	mUp       = promauto.NewGaugeVec(prometheus.GaugeOpts{Name: "ingest_connected", Help: "1 when connected."}, []string{"to"})
	mStation  = promauto.NewGaugeVec(prometheus.GaugeOpts{Name: "station_online", Help: "Station link state from MQTT birth and last will."}, []string{"station"})
	mLastSeen = promauto.NewGaugeVec(prometheus.GaugeOpts{Name: "station_last_reading_timestamp_seconds", Help: "Source time of the newest reading from a station."}, []string{"station"})
	mBroker   = promauto.NewGaugeVec(prometheus.GaugeOpts{Name: "mosquitto_sys", Help: "Selected Mosquitto $SYS values."}, []string{"name"})
)

const (
	lateAfter   = 10 * time.Second
	futureAfter = 5 * time.Second
)

// check validates a payload. An error means it cannot be understood at all.
func check(topic string, body []byte, now time.Time) (*msg.Enriched, error) {
	st, pu, sg, ok := msg.ParseDataTopic(topic)
	if !ok {
		return nil, fmt.Errorf("topic")
	}
	e := &msg.Enriched{Ingest: now.UnixMilli()}
	if err := json.Unmarshal(body, &e.Reading); err != nil {
		return nil, fmt.Errorf("json")
	}
	rng, known := msg.Ranges[sg]
	switch {
	case e.Station != st || e.Pump != pu || e.Signal != sg:
		return nil, fmt.Errorf("identity") // payload disagrees with the topic it came on
	case !known:
		return nil, fmt.Errorf("signal")
	case e.TS <= 0 || e.TS > now.Add(24*time.Hour).UnixMilli() || e.Seq <= 0:
		return nil, fmt.Errorf("fields")
	}
	switch {
	case e.Value == nil:
		e.Quality, e.Reasons = msg.Bad, msg.MissingValue
	case *e.Value < rng.Lo || *e.Value > rng.Hi:
		e.Quality, e.Reasons = msg.Bad, msg.OutOfRange
	}
	age := now.Sub(time.UnixMilli(e.TS))
	if age < -futureAfter {
		e.Reasons |= msg.FutureClock
		e.Quality = max(e.Quality, msg.Uncertain)
	}
	if age > lateAfter {
		e.Reasons |= msg.Late
	}
	return e, nil
}

type service struct {
	seen     *dedupe.Filter
	raw      chan mqtt.Message
	out      chan rmq.Item
	lastSeen map[string]int64
}

func (s *service) handle(m mqtt.Message) {
	now := time.Now()
	mReceived.Inc()
	e, err := check(m.Topic(), m.Payload(), now)
	if err != nil {
		mReject.WithLabelValues(err.Error()).Inc()
		s.out <- rmq.Item{Key: msg.KeyDead, Body: m.Payload(), OnSafe: m.Ack,
			Headers: amqp.Table{"reason": "ingest: " + err.Error(), "topic": m.Topic()}}
		return
	}
	key := e.Sensor()
	state := s.seen.Check(key, e.Boot, e.Seq)
	if state == dedupe.Seen {
		mDup.Inc()
		m.Ack()
		return
	}
	// A repeat of a reading that is still pending is sent as well: the first
	// copy may yet fail, and the database removes the extra one.
	mQuality.WithLabelValues([]string{"good", "uncertain", "bad"}[e.Quality]).Inc()
	if e.Reasons&msg.Late != 0 {
		mLate.Inc()
	}
	if e.TS > s.lastSeen[e.Station] {
		s.lastSeen[e.Station] = e.TS
		mLastSeen.WithLabelValues(e.Station).Set(float64(e.TS) / 1000)
	}
	body, _ := json.Marshal(e)
	boot, seq := e.Boot, e.Seq
	mWaiting.Inc()
	s.out <- rmq.Item{Key: msg.KeyReading, Body: body, OnSafe: func() {
		s.seen.Confirm(key, boot, seq)
		m.Ack()
		mConfirm.Observe(time.Since(now).Seconds())
		mSafe.Inc()
		mWaiting.Dec()
	}}
}

func (s *service) status(m mqtt.Message) {
	var st msg.Status
	if json.Unmarshal(m.Payload(), &st) != nil || st.Station == "" {
		m.Ack()
		return
	}
	if st.TS == 0 { // a last will is written in advance, so it has no time
		st.TS = time.Now().UnixMilli()
	}
	v := 0.0
	if st.Online {
		v = 1
	}
	mStation.WithLabelValues(st.Station).Set(v)
	body, _ := json.Marshal(st)
	s.out <- rmq.Item{Key: msg.KeyStatus, Body: body, OnSafe: m.Ack}
}

func setUp(to string, up bool) {
	v := 0.0
	if up {
		v = 1
	}
	mUp.WithLabelValues(to).Set(v)
}

func main() {
	log.SetFlags(log.LstdFlags | log.LUTC)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	unsafe := env.Str("INGEST_UNSAFE", "") == "true"
	if unsafe {
		log.Print("WARNING: running without confirms; readings will be lost on failures")
	}
	http.Handle("/metrics", promhttp.Handler())
	http.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprintln(w, "ok") })
	go func() { log.Fatal(http.ListenAndServe(env.Str("METRICS_ADDR", ":2111"), nil)) }()

	// raw is larger than Mosquitto's in-flight limit, so the MQTT handler never
	// blocks and keep-alives survive a long RabbitMQ outage.
	s := &service{seen: dedupe.NewFilter(), raw: make(chan mqtt.Message, 20000), out: make(chan rmq.Item, 1000), lastSeen: map[string]int64{}}
	pub := &rmq.Publisher{URL: env.Str("AMQP_URL", "amqp://rig:rig-dev-only@localhost:5672/"), Unsafe: unsafe,
		MaxStorage: env.Int("STORAGE_QUEUE_BYTES", rmq.StorageBytes), MaxDetect: env.Int("DETECT_QUEUE_BYTES", rmq.DetectBytes),
		OnRetry: func(n int) { mRetry.Add(float64(n)) }, OnUp: func(up bool) { setUp("rabbitmq", up) }}
	packed := make(chan rmq.Item, 100)
	go rmq.Pack(s.out, packed, env.Int("PUBLISH_BATCH", 100), env.Dur("PUBLISH_LINGER", 10*time.Millisecond))
	go pub.Run(ctx, packed)
	go func() {
		for m := range s.raw {
			mBacklog.Set(float64(len(s.raw)))
			s.handle(m)
		}
	}()

	opts := mqtt.NewClientOptions().AddBroker(env.Str("MQTT_URL", "tcp://localhost:1883")).
		SetClientID("rigsignal-ingest").SetCleanSession(false).SetAutoAckDisabled(true).SetOrderMatters(true).
		SetConnectRetry(true).SetConnectRetryInterval(time.Second).SetMaxReconnectInterval(2 * time.Second).
		SetKeepAlive(30 * time.Second).
		SetConnectionLostHandler(func(_ mqtt.Client, err error) { log.Printf("mqtt lost: %v", err); setUp("mqtt", false) })
	enqueue := func(_ mqtt.Client, m mqtt.Message) { s.raw <- m }
	// Messages queued while we were away can arrive before the subscribe returns.
	opts.SetDefaultPublishHandler(enqueue)
	opts.SetOnConnectHandler(func(c mqtt.Client) {
		setUp("mqtt", true)
		c.Subscribe(msg.TopicRoot+"/+/+/+/data", 1, enqueue)
		c.Subscribe(msg.TopicRoot+"/+/status", 1, func(_ mqtt.Client, m mqtt.Message) { go s.status(m) })
		for name, topic := range map[string]string{
			"dropped": "$SYS/broker/publish/messages/dropped", "stored": "$SYS/broker/store/messages/count"} {
			c.Subscribe(topic, 0, func(_ mqtt.Client, m mqtt.Message) {
				if v, err := strconv.ParseFloat(string(m.Payload()), 64); err == nil {
					mBroker.WithLabelValues(name).Set(v)
				}
				m.Ack()
			})
		}
		log.Print("mqtt connected")
	})
	client := mqtt.NewClient(opts)
	client.Connect()

	<-ctx.Done()
	log.Print("stopping")
	client.Disconnect(500) // unacknowledged messages stay with Mosquitto
}
