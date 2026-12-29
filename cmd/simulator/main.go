// Command simulator publishes repeatable pump data over MQTT, or writes it to a file.
package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"flag"
	"log"
	"math"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"rigsignal/internal/msg"
	"rigsignal/internal/sim"
)

type options struct {
	cfg       sim.Config
	seconds   int64
	skip      int64
	every     int64
	dir       string
	dropRate  float64
	dupRate   float64
	delayRate float64
	broker    string
	metrics   string
	forward   bool
}

func main() {
	log.SetFlags(log.LstdFlags | log.LUTC)
	var o options
	mode := flag.String("mode", "live", "live (MQTT) or file")
	flag.Uint64Var(&o.cfg.Seed, "seed", 42, "noise, faults and delivery problems")
	flag.Uint64Var(&o.cfg.WorldSeed, "world-seed", 7, "pump constants")
	flag.IntVar(&o.cfg.Stations, "stations", 5, "number of stations")
	flag.IntVar(&o.cfg.PumpsPer, "pumps", 10, "pumps per station")
	flag.Int64Var(&o.seconds, "seconds", 0, "length of run; 0 runs until stopped (live only)")
	flag.Int64Var(&o.skip, "skip", 0, "live only: start this many seconds into the run")
	extra := flag.Int("extra-per-kind", 0, "with -skip: also inject this many quick faults of each kind per day")
	flag.Int64Var(&o.every, "every", 1, "file mode: keep one tick in N")
	flag.StringVar(&o.dir, "out", "runs/live", "directory for truth log, ledger and data")
	faults := flag.String("faults", "random", "random, none, or a scenario file")
	perKind := flag.Int("faults-per-kind", 3, "random faults of each kind per simulated day")
	speed := flag.Float64("fault-speed", 1, "shorten drifts by this factor")
	flag.Float64Var(&o.dropRate, "drop-rate", 0.0005, "readings lost before sending")
	flag.Float64Var(&o.dupRate, "dup-rate", 0.005, "readings sent twice")
	flag.Float64Var(&o.delayRate, "delay-rate", 0.005, "readings sent 1 to 30 s late")
	flag.StringVar(&o.broker, "broker", "tcp://localhost:1883", "MQTT broker")
	flag.StringVar(&o.metrics, "metrics", ":2110", "metrics address")
	flag.BoolVar(&o.forward, "store-forward", true, "gateways send their backlog after a lost link")
	flag.Parse()

	if err := os.MkdirAll(o.dir, 0o755); err != nil {
		log.Fatal(err)
	}
	horizon := o.seconds
	if horizon == 0 {
		horizon = 7 * 86400
	}
	var fs []sim.Fault
	switch *faults {
	case "none":
	case "random":
		n := int(math.Ceil(float64(*perKind) * float64(horizon) / 86400))
		fs = sim.Schedule(o.cfg, sim.FaultPlan{PerKind: n, Ticks: horizon, Speed: *speed, Warmup: 120})
		if *extra > 0 {
			n := int(math.Ceil(float64(*extra) * float64(horizon-o.skip) / 86400))
			fs = sim.AddFaults(o.cfg, fs, sim.FaultPlan{PerKind: n, Ticks: horizon - o.skip, Speed: 20, Warmup: 120}, o.skip)
		}
	default:
		f, err := os.Open(*faults)
		if err != nil {
			log.Fatal(err)
		}
		if fs, err = sim.ReadFaults(f); err != nil {
			log.Fatal(err)
		}
		f.Close()
	}
	tf, err := os.Create(filepath.Join(o.dir, "truth.jsonl"))
	if err != nil {
		log.Fatal(err)
	}
	if err := sim.WriteTruth(tf, o.cfg, fs); err != nil {
		log.Fatal(err)
	}
	tf.Close()
	log.Printf("%d pumps, %d faults, seed %d, world %d", o.cfg.Pumps(), len(fs), o.cfg.Seed, o.cfg.WorldSeed)

	if *mode == "file" {
		if o.seconds == 0 {
			log.Fatal("file mode needs -seconds")
		}
		if err := writeFile(o, fs); err != nil {
			log.Fatal(err)
		}
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := runLive(ctx, o, fs); err != nil {
		log.Fatal(err)
	}
}

// writeFile stores float32[tick][pump][signal] after a JSON header line.
func writeFile(o options, fs []sim.Fault) error {
	f, err := os.Create(filepath.Join(o.dir, "data.bin"))
	if err != nil {
		return err
	}
	w := bufio.NewWriterSize(f, 1<<20)
	json.NewEncoder(w).Encode(map[string]any{
		"stations": o.cfg.Stations, "pumps_per_station": o.cfg.PumpsPer, "signals": msg.Signals,
		"seconds": o.seconds, "every": o.every, "seed": o.cfg.Seed, "world_seed": o.cfg.WorldSeed,
	})
	plant := sim.NewPlant(o.cfg, fs)
	delivery := sim.NewDelivery(o.cfg.Seed, 0)
	out := make([][sim.NumSignals]float64, o.cfg.Pumps())
	row := make([]byte, 4*sim.NumSignals*len(out))
	for t := int64(0); t < o.seconds; t++ {
		plant.Step(out)
		if t%o.every != 0 {
			continue
		}
		for i := range out {
			for s, v := range out[i] {
				if delivery.Chance(o.dropRate) {
					v = math.NaN()
				}
				binary.LittleEndian.PutUint32(row[4*(i*sim.NumSignals+s):], math.Float32bits(float32(v)))
			}
		}
		if _, err := w.Write(row); err != nil {
			return err
		}
	}
	if err := w.Flush(); err != nil {
		return err
	}
	return f.Close()
}
