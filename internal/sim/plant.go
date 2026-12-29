// Package sim models pump stations and injects known faults.
//
// Values depend only on the seeds and the tick number, never on the wall clock,
// so any run can be repeated exactly.
package sim

import (
	"fmt"
	"math"
	"math/rand/v2"
)

const (
	Pressure = iota
	Flow
	Temperature
	Vibration
	NumSignals
)

const day = 86400.0

type Config struct {
	WorldSeed uint64 // pump constants
	Seed      uint64 // noise, faults and delivery problems
	Stations  int
	PumpsPer  int
}

func (c Config) Pumps() int { return c.Stations * c.PumpsPer }

func StationName(i int) string { return fmt.Sprintf("S%02d", i+1) }
func PumpName(i int) string    { return fmt.Sprintf("P%02d", i+1) }

type pump struct {
	// constants
	ratedFlow, head, share, vib0, tempRise float64
	// state
	load, vibAR, thermal float64
	rng                  *rand.Rand
	frozen               [NumSignals]float64
	isFrozen             [NumSignals]bool
}

type station struct {
	phase, ambPhase, ambMean float64
	wander, ambWander        float64
	rng                      *rand.Rand
}

// Plant steps all pumps one second at a time.
type Plant struct {
	cfg      Config
	stations []station
	pumps    []pump
	faults   []Fault
	next     int   // next fault to activate
	active   []int // indexes into faults
	tick     int64
	hidden   map[int][NumSignals]float64 // readings a lost station measured but could not send
}

// Each pump and station has its own random stream, so adding pumps for a load
// test leaves the first ones unchanged.
func stream(seed uint64, kind, i int) *rand.Rand {
	return rand.New(rand.NewPCG(seed, uint64(kind)<<32|uint64(i)))
}

func between(r *rand.Rand, lo, hi float64) float64 { return lo + (hi-lo)*r.Float64() }

func NewPlant(cfg Config, faults []Fault) *Plant {
	p := &Plant{cfg: cfg, faults: faults, hidden: map[int][NumSignals]float64{}}
	for i := 0; i < cfg.Stations; i++ {
		w := stream(cfg.WorldSeed, 1, i)
		p.stations = append(p.stations, station{
			phase: between(w, 0, 2*math.Pi), ambPhase: between(w, 0, 0.5), ambMean: between(w, 18, 26),
			rng: stream(cfg.Seed, 2, i),
		})
	}
	for i := 0; i < cfg.Pumps(); i++ {
		w := stream(cfg.WorldSeed, 3, i)
		p.pumps = append(p.pumps, pump{
			ratedFlow: between(w, 80, 150), head: between(w, 5, 8), share: between(w, 0.92, 1.08),
			vib0: between(w, 1.2, 2.2), tempRise: between(w, 12, 20),
			thermal: math.NaN(), rng: stream(cfg.Seed, 4, i),
		})
	}
	return p
}

// ar advances a first-order random walk with time constant tau and spread sd.
func ar(x, tau, sd float64, r *rand.Rand) float64 {
	a := math.Exp(-1 / tau)
	return a*x + sd*math.Sqrt(1-a*a)*r.NormFloat64()
}

func round(x, step float64) float64 { return math.Round(x/step) * step }

// effect is the sum of active faults on one pump.
type effect struct {
	bearing, bearingHeat, impeller  float64
	blockFlow, blockPress, blockVib float64
}

// Step fills out[pump][signal] for the next second. NaN means no reading.
func (p *Plant) Step(out [][NumSignals]float64) {
	t := p.tick
	p.tick++
	for p.next < len(p.faults) && p.faults[p.next].Start <= t {
		p.active = append(p.active, p.next)
		p.next++
	}
	keep := p.active[:0]
	for _, i := range p.active {
		if p.faults[i].End > t {
			keep = append(keep, i)
		}
	}
	p.active = keep

	var eff map[int]*effect
	for _, i := range p.active {
		f := &p.faults[i]
		if f.Class != ClassEquipment {
			continue
		}
		if eff == nil {
			eff = map[int]*effect{}
		}
		e := eff[f.Pump]
		if e == nil {
			e = &effect{}
			eff[f.Pump] = e
		}
		f.apply(t, e)
	}

	frac := float64(t) / day
	for s := range p.stations {
		st := &p.stations[s]
		st.wander = ar(st.wander, 1800, 0.03, st.rng)
		st.ambWander = ar(st.ambWander, 7200, 0.8, st.rng)
		demand := 0.75 + 0.15*math.Sin(2*math.Pi*frac+st.phase) + st.wander
		ambient := st.ambMean + 6*math.Sin(2*math.Pi*frac+st.ambPhase) + st.ambWander
		for k := 0; k < p.cfg.PumpsPer; k++ {
			i := s*p.cfg.PumpsPer + k
			pu := &p.pumps[i]
			var e effect
			if x := eff[i]; x != nil {
				e = *x
			}
			r := pu.rng
			pu.load = ar(pu.load, 600, 0.01, r)
			pu.vibAR = ar(pu.vibAR, 60, 0.04, r)
			load := math.Max(0.1, demand*pu.share+pu.load)

			flow := pu.ratedFlow * load * (1 - e.impeller) * (1 - e.blockFlow)
			press := pu.head * (1.25 - 0.35*load*load) * (1 - 0.8*e.impeller) * (1 + e.blockPress)
			target := ambient + 25 + pu.tempRise*load + e.bearingHeat
			if math.IsNaN(pu.thermal) {
				pu.thermal = target
			}
			pu.thermal += (target - pu.thermal) / 900
			vib := pu.vib0 * (0.7 + 0.5*load) * (1 + pu.vibAR) * (1 + e.bearing + e.blockVib)

			out[i][Pressure] = round(press*(1+0.004*r.NormFloat64()), 0.001)
			out[i][Flow] = round(flow*(1+0.006*r.NormFloat64()), 0.01)
			out[i][Temperature] = round(pu.thermal+0.15*r.NormFloat64(), 0.01)
			out[i][Vibration] = round(vib*(1+0.03*r.NormFloat64()), 0.001)
		}
	}
	p.sensorFaults(t, out)
}

// sensorFaults corrupts what the instrument reports, leaving the pump healthy.
func (p *Plant) sensorFaults(t int64, out [][NumSignals]float64) {
	for _, i := range p.active {
		f := &p.faults[i]
		switch f.Kind {
		case SensorDrift:
			out[f.Pump][f.Signal] += f.Magnitude * f.ramp(t)
		case SensorSpike:
			if f.Impossible {
				out[f.Pump][f.Signal] = f.Magnitude
			} else {
				out[f.Pump][f.Signal] += f.Magnitude
			}
		case Stuck:
			pu := &p.pumps[f.Pump]
			if t == f.Start {
				pu.frozen[f.Signal] = out[f.Pump][f.Signal]
			}
			out[f.Pump][f.Signal] = pu.frozen[f.Signal]
		case LostSensor:
			out[f.Pump][f.Signal] = math.NaN()
		case LostStation:
			for k := 0; k < p.cfg.PumpsPer; k++ {
				i := f.Station*p.cfg.PumpsPer + k
				p.hidden[i] = out[i]
				for s := range out[i] {
					out[i][s] = math.NaN()
				}
			}
		}
	}
}

// StationDown reports whether a station's link is cut at the last stepped tick.
func (p *Plant) StationDown(s int) bool {
	for _, i := range p.active {
		if p.faults[i].Kind == LostStation && p.faults[i].Station == s {
			return true
		}
	}
	return false
}

// Hidden returns what a lost station measured at the last tick.
func (p *Plant) Hidden(pump, signal int) float64 { return p.hidden[pump][signal] }
