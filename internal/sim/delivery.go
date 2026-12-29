package sim

import "math/rand/v2"

// Delivery draws seeded delivery problems for one station.
type Delivery struct{ r *rand.Rand }

func NewDelivery(seed uint64, station int) *Delivery {
	return &Delivery{stream(seed, 6, station)}
}

func (d *Delivery) Chance(p float64) bool { return d.r.Float64() < p }

// DelayMS is between 1 and 30 seconds.
func (d *Delivery) DelayMS() int64 { return 1000 + d.r.Int64N(29000) }
