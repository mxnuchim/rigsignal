package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	mqtt "github.com/eclipse/paho.mqtt.golang"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"rigsignal/internal/msg"
	"rigsignal/internal/sim"
)

var (
	mSent    = promauto.NewCounter(prometheus.CounterOpts{Name: "sim_readings_sent_total", Help: "Readings handed to MQTT, without injected duplicates."})
	mAcked   = promauto.NewCounter(prometheus.CounterOpts{Name: "sim_readings_acked_total", Help: "Publishes acknowledged by the broker."})
	mDropped = promauto.NewCounter(prometheus.CounterOpts{Name: "sim_readings_dropped_total", Help: "Readings dropped on purpose before sending."})
	mDup     = promauto.NewCounter(prometheus.CounterOpts{Name: "sim_duplicates_total", Help: "Injected duplicates."})
	mLag     = promauto.NewGauge(prometheus.GaugeOpts{Name: "sim_schedule_lag_seconds", Help: "How far the simulator is behind real time."})
	mFaults  = promauto.NewGauge(prometheus.GaugeOpts{Name: "sim_stations_down", Help: "Stations with an injected link loss."})
)

// ledger is what the simulator truly sent. Loss is counted against it.
type ledger struct {
	Boot    int64              `json:"boot"`
	StartMS int64              `json:"start_ms"`
	Ticks   int64              `json:"ticks"`
	Sent    int64              `json:"sent"`
	Dropped map[string][]int64 `json:"dropped"` // sequence numbers never sent
	Unacked map[string][]int64 `json:"unacked"` // sent, but the broker never confirmed
	Last    map[string]int64   `json:"last"`    // last sequence number; the first is 1
	DupSent int64              `json:"duplicates_sent"`
}

type outgoing struct {
	r   msg.Reading
	due int64 // ms
	dup bool
}

type inflight struct {
	tok    mqtt.Token
	sensor string
	seq    int64
	dup    bool
}

// gateway is one station: one MQTT connection carrying all its pumps.
type gateway struct {
	o        options
	idx      int
	name     string
	boot     int64
	client   mqtt.Client
	down     atomic.Bool
	mu       sync.Mutex
	conn     net.Conn
	delivery *sim.Delivery
	in       chan []outgoing
	tokens   chan inflight
	seq      []int64
	delayed  []outgoing
	backlog  []outgoing
	// results
	sent, dups       int64
	dropped, unacked map[string][]int64
}

func newGateway(o options, idx int, boot int64) *gateway {
	g := &gateway{o: o, idx: idx, name: sim.StationName(idx), boot: boot,
		delivery: sim.NewDelivery(o.cfg.Seed, idx), in: make(chan []outgoing, 600),
		tokens: make(chan inflight, 4000), seq: make([]int64, o.cfg.PumpsPer*sim.NumSignals),
		dropped: map[string][]int64{}, unacked: map[string][]int64{}}
	status := func(on bool) []byte {
		b, _ := json.Marshal(msg.Status{Station: g.name, Online: on, TS: time.Now().UnixMilli()})
		return b
	}
	opts := mqtt.NewClientOptions().AddBroker(o.broker).
		SetClientID("gw-"+g.name).SetCleanSession(false).SetOrderMatters(false).
		SetAutoReconnect(true).SetMaxReconnectInterval(2*time.Second).
		SetConnectRetry(true).SetConnectRetryInterval(time.Second).
		SetKeepAlive(15*time.Second).
		SetBinaryWill(msg.StatusTopic(g.name), []byte(fmt.Sprintf(`{"st":%q,"online":false,"ts":0}`, g.name)), 1, true).
		SetOnConnectHandler(func(c mqtt.Client) { c.Publish(msg.StatusTopic(g.name), 1, true, status(true)) }).
		SetCustomOpenConnectionFn(func(u *url.URL, _ mqtt.ClientOptions) (net.Conn, error) {
			if g.down.Load() {
				return nil, errors.New("station link is down")
			}
			c, err := net.DialTimeout("tcp", u.Host, 5*time.Second)
			if err == nil {
				g.mu.Lock()
				g.conn = c
				g.mu.Unlock()
			}
			return c, err
		})
	g.client = mqtt.NewClient(opts)
	return g
}

// cut breaks the TCP connection without saying goodbye, so the broker sends the last will.
func (g *gateway) cut(down bool) {
	if g.down.Swap(down) == down {
		return
	}
	log.Printf("%s link down=%v", g.name, down)
	if down {
		mFaults.Inc()
		g.mu.Lock()
		if g.conn != nil {
			g.conn.Close()
		}
		g.mu.Unlock()
	} else {
		mFaults.Dec()
	}
}

func (g *gateway) publish(m outgoing) {
	m.r.Pub = time.Now().UnixMilli()
	b, _ := json.Marshal(&m.r)
	tok := g.client.Publish(msg.DataTopic(m.r.Station, m.r.Pump, m.r.Signal), 1, false, b)
	g.tokens <- inflight{tok, m.r.Sensor(), m.r.Seq, m.dup}
	if m.dup {
		g.dups++
		mDup.Inc()
	} else {
		g.sent++
		mSent.Inc()
	}
}

// send publishes readings as they fall due, holding them while the link is down.
func (g *gateway) send() {
	defer close(g.tokens)
	handle := func(m outgoing) {
		if g.down.Load() {
			g.backlog = append(g.backlog, m)
			return
		}
		g.publish(m)
	}
	flushDue := func(now int64) {
		keep := g.delayed[:0]
		for _, m := range g.delayed {
			if m.due <= now {
				handle(m)
			} else {
				keep = append(keep, m)
			}
		}
		g.delayed = keep
	}
	for batch := range g.in {
		for _, m := range batch {
			if wait := m.due - time.Now().UnixMilli(); wait > 1000 {
				g.delayed = append(g.delayed, m)
				continue
			} else if wait > 0 {
				time.Sleep(time.Duration(wait) * time.Millisecond)
			}
			handle(m)
		}
		flushDue(time.Now().UnixMilli())
		if !g.down.Load() && g.client.IsConnectionOpen() {
			n := min(len(g.backlog), 500) // a gateway sends its backlog at a limited rate
			for _, m := range g.backlog[:n] {
				g.publish(m)
			}
			g.backlog = g.backlog[n:]
		}
	}
	g.cut(false)
	flushDue(math.MaxInt64)
	for _, m := range g.backlog {
		g.publish(m)
	}
}

// confirm waits for the broker to acknowledge each publish.
func (g *gateway) confirm(done *sync.WaitGroup) {
	defer done.Done()
	var deadline <-chan time.Time
	for f := range g.tokens {
		select {
		case <-f.tok.Done():
			if f.tok.Error() == nil {
				mAcked.Inc()
				continue
			}
		case <-func() <-chan time.Time {
			if deadline == nil && stopping.Load() {
				deadline = time.After(60 * time.Second)
			}
			if deadline != nil {
				return deadline
			}
			return time.After(10 * time.Minute)
		}():
		}
		if !f.dup {
			g.unacked[f.sensor] = append(g.unacked[f.sensor], f.seq)
		}
	}
}

var stopping atomic.Bool

func runLive(ctx context.Context, o options, fs []sim.Fault) error {
	go func() {
		http.Handle("/metrics", promhttp.Handler())
		log.Print(http.ListenAndServe(o.metrics, nil))
	}()
	plant := sim.NewPlant(o.cfg, fs)
	out := make([][sim.NumSignals]float64, o.cfg.Pumps())
	for range o.skip { // continue a week that was already recorded
		plant.Step(out)
	}
	start := time.Now().Add(2 * time.Second).Truncate(time.Second)
	boot := start.UnixMilli()
	gws := make([]*gateway, o.cfg.Stations)
	var sending, confirming sync.WaitGroup
	for i := range gws {
		g := newGateway(o, i, boot)
		gws[i] = g
		if tok := g.client.Connect(); !tok.WaitTimeout(60*time.Second) || tok.Error() != nil {
			return fmt.Errorf("connect %s: %v", g.name, tok.Error())
		}
		sending.Add(1)
		confirming.Add(1)
		go func() { defer sending.Done(); g.send() }()
		go g.confirm(&confirming)
	}
	if d := time.Since(start); d > 0 { // connecting many gateways can take a while
		start = time.Now().Add(time.Second).Truncate(time.Second)
	}
	zero := start.Add(-time.Duration(o.skip) * time.Second) // the truth log counts from here
	meta, _ := json.Marshal(map[string]any{"start_ms": zero.UnixMilli(), "seed": o.cfg.Seed, "world_seed": o.cfg.WorldSeed, "stations": o.cfg.Stations, "pumps_per_station": o.cfg.PumpsPer})
	if err := os.WriteFile(filepath.Join(o.dir, "run.json"), meta, 0o644); err != nil {
		return err
	}

	var t int64
	for ; (o.seconds == 0 || t+o.skip < o.seconds) && ctx.Err() == nil; t++ {
		at := start.Add(time.Duration(t) * time.Second)
		if d := time.Until(at); d > 0 {
			select {
			case <-time.After(d):
			case <-ctx.Done():
			}
		}
		if ctx.Err() != nil {
			break
		}
		mLag.Set(time.Since(at).Seconds())
		plant.Step(out)
		for s, g := range gws {
			g.cut(plant.StationDown(s))
			g.tick(out[s*o.cfg.PumpsPer:(s+1)*o.cfg.PumpsPer], at.UnixMilli(), plant, s)
		}
	}
	log.Printf("stopping after %d ticks", t)
	stopping.Store(true)
	for _, g := range gws {
		close(g.in)
	}
	sending.Wait()
	confirming.Wait()

	l := ledger{Boot: boot, StartMS: start.UnixMilli(), Ticks: t, Dropped: map[string][]int64{}, Unacked: map[string][]int64{}, Last: map[string]int64{}}
	for s, g := range gws {
		g.client.Disconnect(250)
		l.Sent += g.sent
		l.DupSent += g.dups
		for k, v := range g.dropped {
			l.Dropped[k] = v
		}
		for k, v := range g.unacked {
			l.Unacked[k] = v
		}
		for i, last := range g.seq {
			l.Last[sim.StationName(s)+"/"+sim.PumpName(i/sim.NumSignals)+"/"+msg.Signals[i%sim.NumSignals]] = last
		}
	}
	b, _ := json.Marshal(l)
	log.Printf("sent %d readings, %d duplicates, %d sensors with unacknowledged readings", l.Sent, l.DupSent, len(l.Unacked))
	return os.WriteFile(filepath.Join(o.dir, "ledger.json"), b, 0o644)
}

// tick turns one second of one station into messages. Stations are spread across
// the second, as real gateways are not synchronised.
func (g *gateway) tick(vals [][sim.NumSignals]float64, atMS int64, plant *sim.Plant, s int) {
	batch := make([]outgoing, 0, len(vals)*sim.NumSignals+4)
	offset := int64(900 * s / g.o.cfg.Stations)
	stationDown := g.down.Load()
	for i := range vals {
		for sg, v := range vals[i] {
			k := i*sim.NumSignals + sg
			// Draw every time so the random stream does not depend on faults.
			drop, dup, late := g.delivery.Chance(g.o.dropRate), g.delivery.Chance(g.o.dupRate), g.delivery.Chance(g.o.delayRate)
			delay := g.delivery.DelayMS()
			if math.IsNaN(v) {
				if !stationDown || !g.o.forward {
					continue // the instrument produced nothing
				}
				v = plant.Hidden(s*g.o.cfg.PumpsPer+i, sg) // measured during the outage, sent afterwards
			}
			g.seq[k]++
			m := outgoing{r: msg.Reading{Station: g.name, Pump: sim.PumpName(i), Signal: msg.Signals[sg],
				TS: atMS + offset, Boot: g.boot, Seq: g.seq[k], Value: &v}, due: atMS + offset}
			if drop {
				g.dropped[m.r.Sensor()] = append(g.dropped[m.r.Sensor()], m.r.Seq)
				mDropped.Inc()
				continue
			}
			if late {
				m.due += delay
			}
			batch = append(batch, m)
			if dup {
				d := m
				d.dup = true
				if delay%2 == 0 { // half arrive at once, half after a pause
					d.due += 1500 + delay%3000
				}
				batch = append(batch, d)
			}
		}
	}
	g.in <- batch
}
