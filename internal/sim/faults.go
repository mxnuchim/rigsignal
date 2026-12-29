package sim

import (
	"encoding/json"
	"io"
	"math"
	"math/rand/v2"
	"slices"
	"sort"

	"rigsignal/internal/msg"
)

type Kind string

const (
	SensorDrift  Kind = "sensor_drift"
	BearingWear  Kind = "bearing_wear"
	ImpellerWear Kind = "impeller_wear"
	SensorSpike  Kind = "sensor_spike"
	Blockage     Kind = "blockage"
	Stuck        Kind = "stuck"
	LostSensor   Kind = "lost_sensor"
	LostStation  Kind = "lost_station"
)

var Kinds = []Kind{SensorDrift, BearingWear, ImpellerWear, SensorSpike, Blockage, Stuck, LostSensor, LostStation}

type Class string

const (
	ClassSensor     Class = "sensor"
	ClassEquipment  Class = "equipment"
	ClassConnection Class = "connection"
)

// Fault is one injected fault. Start and End are ticks (seconds from run start).
type Fault struct {
	ID         int     `json:"id"`
	Kind       Kind    `json:"kind"`
	Class      Class   `json:"class"`
	Station    int     `json:"station"`
	Pump       int     `json:"pump"`   // index across all stations, -1 for a whole station
	Signal     int     `json:"signal"` // -1 when it affects more than one
	Start      int64   `json:"start"`
	End        int64   `json:"end"`
	RampEnd    int64   `json:"ramp_end"`
	Magnitude  float64 `json:"magnitude"`
	Impossible bool    `json:"impossible,omitempty"`
}

func (f *Fault) ramp(t int64) float64 {
	if f.RampEnd <= f.Start {
		return 1
	}
	return math.Min(1, float64(t-f.Start)/float64(f.RampEnd-f.Start))
}

func (f *Fault) apply(t int64, e *effect) {
	r := f.ramp(t)
	switch f.Kind {
	case BearingWear: // vibration leads, heat follows from 30% of the way in
		e.bearing += f.Magnitude * r
		e.bearingHeat += 9 * f.Magnitude * math.Max(0, (r-0.3)/0.7)
	case ImpellerWear:
		e.impeller += f.Magnitude * r
	case Blockage:
		e.blockFlow += f.Magnitude
		e.blockPress += 0.25 * f.Magnitude
		e.blockVib += 1.7 * f.Magnitude
	}
}

// FaultPlan says how many faults to place. Speed > 1 shortens drifts for demos.
type FaultPlan struct {
	PerKind int
	Ticks   int64
	Speed   float64
	Warmup  int64 // no faults before this tick
}

// Schedule places faults at random without overlap on the same pump, so each
// alarm can be matched to at most one cause.
func Schedule(cfg Config, plan FaultPlan) []Fault {
	r := stream(cfg.Seed, 5, 0)
	if plan.Speed <= 0 {
		plan.Speed = 1
	}
	gap := int64(3600 / plan.Speed)
	var out []Fault
	clash := func(f Fault) bool {
		for _, o := range out {
			samePump := o.Pump == f.Pump || o.Kind == LostStation || f.Kind == LostStation
			if o.Station == f.Station && samePump && f.Start < o.End+gap && o.Start < f.End+gap {
				return true
			}
		}
		return false
	}
	for n := 0; n < plan.PerKind; n++ {
		for _, k := range Kinds {
			for try := 0; try < 300; try++ {
				f := draw(r, cfg, k, plan)
				if f.Start < plan.Warmup || f.End+gap > plan.Ticks || clash(f) {
					continue
				}
				out = append(out, f)
				break
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Start < out[j].Start })
	for i := range out {
		out[i].ID = i + 1
	}
	return out
}

// AddFaults schedules more faults after tick skip, keeping clear of stations
// and pumps that already have one at the time.
func AddFaults(cfg Config, have []Fault, plan FaultPlan, skip int64) []Fault {
	cfg.Seed++ // a different draw from the first schedule
	out := slices.Clone(have)
	for _, f := range Schedule(cfg, plan) {
		f.Start += skip
		f.End += skip
		if f.RampEnd > 0 {
			f.RampEnd += skip
		}
		if !slices.ContainsFunc(have, func(o Fault) bool {
			same := o.Pump == f.Pump || o.Kind == LostStation || f.Kind == LostStation
			return same && o.Station == f.Station && f.Start < o.End+3600 && o.Start < f.End+600
		}) {
			out = append(out, f)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Start < out[j].Start })
	for i := range out {
		out[i].ID = i + 1
	}
	return out
}

func draw(r *rand.Rand, cfg Config, k Kind, plan FaultPlan) Fault {
	pu := r.IntN(cfg.Pumps())
	f := Fault{Kind: k, Pump: pu, Station: pu / cfg.PumpsPer, Signal: -1, Class: ClassSensor}
	f.Start = plan.Warmup + r.Int64N(max(1, plan.Ticks-plan.Warmup))
	sign := 1.0
	if r.IntN(2) == 0 {
		sign = -1
	}
	secs := func(lo, hi float64) int64 { return int64(between(r, lo, hi)) }
	drift := func() {
		f.RampEnd = f.Start + int64(between(r, 2, 6)*3600/plan.Speed)
		f.End = f.RampEnd + int64(3600/plan.Speed)
	}
	switch k {
	case SensorDrift:
		f.Signal = r.IntN(NumSignals)
		drift()
		f.Magnitude = sign * [NumSignals]float64{
			between(r, 0.4, 1.3), between(r, 6, 20), between(r, 5, 15), between(r, 0.4, 1.3)}[f.Signal]
	case SensorSpike:
		f.Signal = r.IntN(NumSignals)
		f.End = f.Start + 1 + r.Int64N(5)
		if f.Impossible = r.Float64() < 0.4; f.Impossible {
			f.Magnitude = []float64{-999, 9999}[r.IntN(2)]
		} else {
			f.Magnitude = [NumSignals]float64{
				sign * between(r, 1.5, 5), sign * between(r, 20, 60),
				sign * between(r, 15, 40), between(r, 2, 8)}[f.Signal]
		}
	case Stuck:
		f.Signal = r.IntN(NumSignals)
		f.End = f.Start + secs(600, 3600)
	case LostSensor:
		f.Signal = r.IntN(NumSignals)
		f.Class = ClassConnection
		f.End = f.Start + secs(120, 1800)
	case LostStation:
		f.Pump, f.Class = -1, ClassConnection
		f.End = f.Start + secs(120, 900)
	case BearingWear:
		f.Class = ClassEquipment
		drift()
		f.Magnitude = between(r, 0.6, 2)
	case ImpellerWear:
		f.Class = ClassEquipment
		drift()
		f.Magnitude = between(r, 0.08, 0.25)
	case Blockage:
		f.Class = ClassEquipment
		f.End = f.Start + secs(120, 600)
		f.Magnitude = between(r, 0.25, 0.6)
	}
	return f
}

// WriteTruth writes the fault log used only for scoring, one JSON object a line.
func WriteTruth(w io.Writer, cfg Config, faults []Fault) error {
	enc := json.NewEncoder(w)
	for _, f := range faults {
		row := struct {
			Fault
			StationName string `json:"station_name"`
			PumpName    string `json:"pump_name,omitempty"`
			SignalName  string `json:"signal_name,omitempty"`
		}{Fault: f, StationName: StationName(f.Station)}
		if f.Pump >= 0 {
			row.PumpName = PumpName(f.Pump % cfg.PumpsPer)
		}
		if f.Signal >= 0 {
			row.SignalName = msg.Signals[f.Signal]
		}
		if err := enc.Encode(row); err != nil {
			return err
		}
	}
	return nil
}

// ReadFaults loads a hand-written scenario: a JSON array of faults.
func ReadFaults(rd io.Reader) ([]Fault, error) {
	var fs []Fault
	if err := json.NewDecoder(rd).Decode(&fs); err != nil {
		return nil, err
	}
	sort.SliceStable(fs, func(i, j int) bool { return fs[i].Start < fs[j].Start })
	return fs, nil
}
