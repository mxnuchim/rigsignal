// Command writer moves readings from RabbitMQ to TimescaleDB in batches.
// Messages are acknowledged only after the database commit.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/HdrHistogram/hdrhistogram-go"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	amqp "github.com/rabbitmq/amqp091-go"

	"rigsignal/internal/env"
	"rigsignal/internal/msg"
	"rigsignal/internal/rmq"
	"rigsignal/internal/store"
)

var (
	mRows    = promauto.NewCounter(prometheus.CounterOpts{Name: "writer_rows_committed_total", Help: "New rows committed."})
	mRepeat  = promauto.NewCounter(prometheus.CounterOpts{Name: "writer_rows_repeated_total", Help: "Rows already in the database."})
	mRetry   = promauto.NewCounter(prometheus.CounterOpts{Name: "writer_db_retries_total", Help: "Batches retried because the database was unavailable."})
	mDead    = promauto.NewCounter(prometheus.CounterOpts{Name: "writer_dead_lettered_total", Help: "Rows sent to the dead-letter queue."})
	mUp      = promauto.NewGaugeVec(prometheus.GaugeOpts{Name: "writer_connected", Help: "1 when connected."}, []string{"to"})
	mBatch   = promauto.NewHistogram(prometheus.HistogramOpts{Name: "writer_batch_rows", Help: "Rows per batch.", Buckets: prometheus.ExponentialBuckets(1, 2, 13)})
	mCommit  = promauto.NewHistogram(prometheus.HistogramOpts{Name: "writer_commit_seconds", Help: "Time to store one batch.", Buckets: prometheus.ExponentialBuckets(0.001, 2, 14)})
	mLatency = promauto.NewHistogram(prometheus.HistogramOpts{Name: "pipeline_delay_seconds", Help: "Gateway publish to database commit.", Buckets: prometheus.ExponentialBuckets(0.005, 1.6, 22)})
)

// delays keeps every measured delay to 3 significant digits, for exact
// percentiles in load tests. Prometheus buckets are too coarse for that.
type delays struct {
	mu sync.Mutex
	h  *hdrhistogram.Histogram
}

func (d *delays) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	d.mu.Lock()
	defer d.mu.Unlock()
	json.NewEncoder(w).Encode(map[string]any{"count": d.h.TotalCount(), "p50_ms": d.h.ValueAtQuantile(50),
		"p95_ms": d.h.ValueAtQuantile(95), "p99_ms": d.h.ValueAtQuantile(99), "p999_ms": d.h.ValueAtQuantile(99.9), "max_ms": d.h.Max()})
	if r.URL.Query().Get("reset") == "1" {
		d.h.Reset()
	}
}

type row struct {
	e    *msg.Enriched
	body []byte
}

type writer struct {
	db       *store.Store
	batch    int
	wait     time.Duration
	prefetch int
	delays   *delays
}

func setUp(to string, up bool) {
	v := 0.0
	if up {
		v = 1
	}
	mUp.WithLabelValues(to).Set(v)
}

func dead(ch *amqp.Channel, body []byte, why string) error {
	dc, err := ch.PublishWithDeferredConfirm(msg.Exchange, msg.KeyDead, true, false, amqp.Publishing{
		ContentType: "application/json", Body: body, DeliveryMode: amqp.Persistent, Headers: amqp.Table{"reason": "writer: " + why}})
	if err != nil {
		return err
	}
	if !dc.Wait() {
		return errors.New("dead letter not confirmed")
	}
	mDead.Inc()
	log.Printf("dead-lettered one message: %s", why)
	return nil
}

// store keeps trying through an outage; it gives up only if RabbitMQ is gone,
// in which case the messages will be delivered again.
func (w *writer) store(ctx context.Context, ch *amqp.Channel, rows []row) error {
	backoff := 100 * time.Millisecond
	for {
		began := time.Now()
		n, err := store.InsertIsolating(rows, func(rs []row) (int64, error) {
			es := make([]*msg.Enriched, len(rs))
			for i := range rs {
				es[i] = rs[i].e
			}
			c, cancel := context.WithTimeout(ctx, 30*time.Second)
			defer cancel()
			return w.db.Insert(c, es)
		}, func(r row, err error) error { return dead(ch, r.body, err.Error()) })
		if err == nil {
			setUp("timescaledb", true)
			mCommit.Observe(time.Since(began).Seconds())
			mBatch.Observe(float64(len(rows)))
			mRows.Add(float64(n))
			mRepeat.Add(float64(int64(len(rows)) - n))
			return nil
		}
		if ch.IsClosed() || ctx.Err() != nil {
			return err
		}
		setUp("timescaledb", false)
		mRetry.Inc()
		log.Printf("database: %v; holding %d rows, retry in %s", err, len(rows), backoff)
		select {
		case <-time.After(backoff):
		case <-ctx.Done():
			return ctx.Err()
		}
		backoff = min(backoff*2, 5*time.Second)
	}
}

func (w *writer) session(ctx context.Context, url string) error {
	conn, err := amqp.DialConfig(url, amqp.Config{Heartbeat: 10 * time.Second, Dial: amqp.DefaultDial(5 * time.Second)})
	if err != nil {
		return err
	}
	defer conn.Close()
	ch, err := conn.Channel()
	if err != nil {
		return err
	}
	if err := rmq.Declare(ch, env.Int("STORAGE_QUEUE_BYTES", rmq.StorageBytes), env.Int("DETECT_QUEUE_BYTES", rmq.DetectBytes)); err != nil {
		return err
	}
	if err := errors.Join(ch.Qos(w.prefetch, 0, false), ch.Confirm(false)); err != nil {
		return err
	}
	in, err := ch.Consume(msg.QueueStorage, "writer", false, false, false, false, nil)
	if err != nil {
		return err
	}
	setUp("rabbitmq", true)
	defer setUp("rabbitmq", false)
	log.Print("consuming")

	var rows []row
	var last uint64
	timer := time.NewTimer(w.wait)
	flush := func() error {
		if last == 0 {
			return nil
		}
		if len(rows) > 0 {
			if err := w.store(ctx, ch, rows); err != nil {
				return err
			}
			now := time.Now().UnixMilli()
			w.delays.mu.Lock()
			for _, r := range rows {
				d := max(0, now-r.e.Pub)
				w.delays.h.RecordValue(d)
				mLatency.Observe(float64(d) / 1000)
			}
			w.delays.mu.Unlock()
		}
		if err := ch.Ack(last, true); err != nil {
			return err
		}
		rows, last = rows[:0], 0
		return nil
	}
	for {
		select {
		case d, ok := <-in:
			if !ok {
				return errors.New("rabbitmq channel closed")
			}
			for line := range bytes.SplitSeq(d.Body, []byte{'\n'}) {
				e := &msg.Enriched{}
				if err := json.Unmarshal(line, e); err != nil || e.Station == "" {
					if err := dead(ch, line, "unreadable message"); err != nil {
						return err
					}
					continue
				}
				if len(rows) == 0 {
					timer.Reset(w.wait)
				}
				rows = append(rows, row{e, line})
			}
			last = d.DeliveryTag
			if len(rows) >= w.batch {
				if err := flush(); err != nil {
					return err
				}
			}
		case <-timer.C:
			if err := flush(); err != nil {
				return err
			}
			timer.Reset(w.wait)
		case <-ctx.Done():
			return flush()
		}
	}
}

func main() {
	log.SetFlags(log.LstdFlags | log.LUTC)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	d := &delays{h: hdrhistogram.New(1, 3_600_000, 3)}
	http.Handle("/metrics", promhttp.Handler())
	http.Handle("/delays", d)
	ready := make(chan struct{})
	http.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		select {
		case <-ready:
			fmt.Fprintln(w, "ok")
		default:
			http.Error(w, "schema not ready", http.StatusServiceUnavailable)
		}
	})
	go func() { log.Fatal(http.ListenAndServe(env.Str("METRICS_ADDR", ":2112"), nil)) }()

	pool, err := pgxpool.New(ctx, env.Str("DATABASE_URL", "postgres://rig:rig-dev-only@localhost:55432/rigsignal"))
	if err != nil {
		log.Fatal(err)
	}
	db := store.New(pool)
	for {
		if err := db.Migrate(ctx); err == nil {
			break
		} else if ctx.Err() != nil {
			return
		} else {
			log.Printf("schema: %v", err)
			time.Sleep(time.Second)
		}
	}
	setUp("timescaledb", true)
	close(ready)
	w := &writer{db: db, batch: env.Int("BATCH_ROWS", 1000), wait: env.Dur("BATCH_WAIT", 100*time.Millisecond), prefetch: env.Int("PREFETCH", 500), delays: d}
	for ctx.Err() == nil {
		err := w.session(ctx, env.Str("AMQP_URL", "amqp://rig:rig-dev-only@localhost:5672/"))
		if ctx.Err() == nil {
			log.Printf("session ended: %v", err)
			time.Sleep(time.Second)
		}
	}
}
