package sim

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"math"
	"testing"
)

var cfg = Config{WorldSeed: 7, Seed: 42, Stations: 5, PumpsPer: 10}

func run(c Config, faults []Fault, ticks int) [32]byte {
	p := NewPlant(c, faults)
	out := make([][NumSignals]float64, c.Pumps())
	h := sha256.New()
	for i := 0; i < ticks; i++ {
		p.Step(out)
		binary.Write(h, binary.LittleEndian, out)
	}
	return [32]byte(h.Sum(nil))
}

func TestSameSeedIsIdentical(t *testing.T) {
	plan := FaultPlan{PerKind: 3, Ticks: 86400, Speed: 20}
	a, b := Schedule(cfg, plan), Schedule(cfg, plan)
	var ta, tb bytes.Buffer
	WriteTruth(&ta, cfg, a)
	WriteTruth(&tb, cfg, b)
	if len(a) != 24 || !bytes.Equal(ta.Bytes(), tb.Bytes()) {
		t.Fatalf("truth logs differ or wrong size: %d faults", len(a))
	}
	if run(cfg, a, 5000) != run(cfg, b, 5000) {
		t.Fatal("same seed gave different values")
	}
	other := cfg
	other.Seed++
	if run(cfg, nil, 100) == run(other, nil, 100) {
		t.Fatal("different seeds gave the same values")
	}
}

func TestAddingStationsKeepsExistingPumps(t *testing.T) {
	big := cfg
	big.Stations = 50
	a, b := NewPlant(cfg, nil), NewPlant(big, nil)
	oa, ob := make([][NumSignals]float64, cfg.Pumps()), make([][NumSignals]float64, big.Pumps())
	for i := 0; i < 50; i++ {
		a.Step(oa)
		b.Step(ob)
	}
	for i := range oa {
		if oa[i] != ob[i] {
			t.Fatalf("pump %d changed", i)
		}
	}
}

// effectOf compares a faulty run with the same run without the fault.
func effectOf(f Fault, at int64) (d [NumSignals]float64) {
	c := Config{WorldSeed: 7, Seed: 42, Stations: 1, PumpsPer: 2}
	a, b := NewPlant(c, nil), NewPlant(c, []Fault{f})
	oa, ob := make([][NumSignals]float64, 2), make([][NumSignals]float64, 2)
	for i := int64(0); i <= at; i++ {
		a.Step(oa)
		b.Step(ob)
	}
	for s := range d {
		d[s] = ob[0][s] - oa[0][s]
	}
	return d
}

func TestFaultSignatures(t *testing.T) {
	wear := effectOf(Fault{Kind: BearingWear, Class: ClassEquipment, Signal: -1, Start: 10, RampEnd: 5000, End: 9000, Magnitude: 1}, 8000)
	if wear[Vibration] < 0.5 || wear[Temperature] < 5 || wear[Flow] != 0 {
		t.Errorf("bearing wear should raise vibration and temperature only: %v", wear)
	}
	imp := effectOf(Fault{Kind: ImpellerWear, Class: ClassEquipment, Signal: -1, Start: 10, RampEnd: 5000, End: 9000, Magnitude: 0.2}, 8000)
	if imp[Flow] >= -5 || imp[Pressure] >= -0.3 {
		t.Errorf("impeller wear should lower flow and pressure: %v", imp)
	}
	drift := effectOf(Fault{Kind: SensorDrift, Class: ClassSensor, Signal: Flow, Start: 10, RampEnd: 100, End: 900, Magnitude: 9}, 500)
	if math.Abs(drift[Flow]-9) > 0.02 || drift[Pressure] != 0 || drift[Vibration] != 0 {
		t.Errorf("sensor drift should move one signal: %v", drift)
	}
	lost := effectOf(Fault{Kind: LostStation, Class: ClassConnection, Pump: -1, Start: 10, End: 900}, 500)
	for s, v := range lost {
		if !math.IsNaN(v) {
			t.Errorf("signal %d still reporting with the station lost", s)
		}
	}
}

func TestStuckFreezesAndRecovers(t *testing.T) {
	c := Config{WorldSeed: 7, Seed: 42, Stations: 1, PumpsPer: 1}
	p := NewPlant(c, []Fault{{Kind: Stuck, Signal: Pressure, Start: 100, End: 200}})
	out := make([][NumSignals]float64, 1)
	seen := map[float64]bool{}
	for i := 0; i < 300; i++ {
		p.Step(out)
		if i >= 100 && i < 200 {
			seen[out[0][Pressure]] = true
		}
	}
	if len(seen) != 1 {
		t.Fatalf("stuck sensor gave %d values", len(seen))
	}
}

func TestScheduleHasNoOverlapOnAPump(t *testing.T) {
	fs := Schedule(cfg, FaultPlan{PerKind: 12, Ticks: 2 * 86400, Speed: 1})
	for i, a := range fs {
		for _, b := range fs[i+1:] {
			if a.Station == b.Station && (a.Pump == b.Pump || a.Pump < 0 || b.Pump < 0) && b.Start < a.End {
				t.Fatalf("faults %d and %d overlap", a.ID, b.ID)
			}
		}
	}
}

func TestAddedFaultsKeepClearOfOthers(t *testing.T) {
	c := Config{WorldSeed: 7, Seed: 60, Stations: 5, PumpsPer: 10}
	have := Schedule(c, FaultPlan{PerKind: 8, Ticks: 691200, Speed: 1, Warmup: 120})
	all := AddFaults(c, have, FaultPlan{PerKind: 30, Ticks: 86400, Speed: 20, Warmup: 120}, 604800)
	if len(all) < len(have)+200 {
		t.Fatalf("only %d added", len(all)-len(have))
	}
	old := map[Fault]bool{}
	for _, f := range have {
		f.ID = 0
		old[f] = true
	}
	for i, a := range all {
		if i > 0 && a.Start < all[i-1].Start {
			t.Fatal("not in order of time")
		}
		id := a
		id.ID = 0
		if !old[id] && (a.Start < 604920 || a.End > 691200) {
			t.Fatalf("outside the live part: %+v", a)
		}
		for _, b := range all[:i] {
			if a.Pump == b.Pump && a.Station == b.Station && a.Start < b.End && b.Start < a.End {
				t.Fatalf("overlap: %+v %+v", a, b)
			}
		}
	}
}
