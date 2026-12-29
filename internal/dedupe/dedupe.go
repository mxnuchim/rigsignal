// Package dedupe spots repeated readings by sequence number.
//
// A reading counts as seen only once Confirm is called. Marking it on arrival
// would make the retry after a failed publish look like a duplicate and lose it.
package dedupe

import "sync"

const window = 1024 // sequence numbers remembered per sensor

type State int

const (
	New     State = iota
	Pending       // same reading is on its way to the queue
	Seen          // already safe in the queue
	TooOld        // outside the window; let the database decide
)

type sensor struct {
	boot    int64
	high    int64
	seen    [window / 64]uint64
	pending map[int64]struct{}
}

type Filter struct {
	mu sync.Mutex
	m  map[string]*sensor
}

func NewFilter() *Filter { return &Filter{m: map[string]*sensor{}} }

func (s *sensor) bit(seq int64) (int, uint64) {
	i := seq % window
	return int(i / 64), 1 << (i % 64)
}

// Check classifies a reading and marks a new one as pending.
func (f *Filter) Check(key string, boot, seq int64) State {
	f.mu.Lock()
	defer f.mu.Unlock()
	s := f.m[key]
	if s == nil || boot > s.boot {
		s = &sensor{boot: boot, pending: map[int64]struct{}{}}
		f.m[key] = s
	}
	if boot < s.boot || seq < 0 || seq <= s.high-window {
		return TooOld
	}
	if _, ok := s.pending[seq]; ok {
		return Pending
	}
	if w, b := s.bit(seq); seq <= s.high && s.seen[w]&b != 0 {
		return Seen
	}
	s.pending[seq] = struct{}{}
	return New
}

// Confirm records that a reading is safe.
func (f *Filter) Confirm(key string, boot, seq int64) {
	f.mu.Lock()
	defer f.mu.Unlock()
	s := f.m[key]
	if s == nil || s.boot != boot {
		return
	}
	delete(s.pending, seq)
	if seq <= s.high-window {
		return
	}
	if seq-s.high >= window {
		s.seen = [window / 64]uint64{}
		s.high = seq
	}
	for s.high < seq { // forget numbers leaving the window
		s.high++
		w, b := s.bit(s.high)
		s.seen[w] &^= b
	}
	w, b := s.bit(seq)
	s.seen[w] |= b
}
