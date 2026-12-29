package dedupe

import "testing"

func TestLifecycle(t *testing.T) {
	f := NewFilter()
	want := func(boot, seq int64, s State) {
		t.Helper()
		if got := f.Check("a", boot, seq); got != s {
			t.Fatalf("boot %d seq %d: got %v want %v", boot, seq, got, s)
		}
	}
	want(1, 1, New)
	want(1, 1, Pending) // redelivered before the confirm: not yet safe to drop
	f.Confirm("a", 1, 1)
	want(1, 1, Seen)

	want(1, 5, New) // out of order
	f.Confirm("a", 1, 5)
	want(1, 3, New)
	f.Confirm("a", 1, 3)
	want(1, 3, Seen)
	want(1, 4, New) // a gap is not a duplicate

	want(1, 5000, New)
	f.Confirm("a", 1, 5000)
	want(1, 3, TooOld)
	want(1, 4999, New) // jumping ahead must not mark skipped numbers as seen

	want(2, 1, New) // restart of the sender resets the sequence
	want(1, 5000, TooOld)
}

func TestWindowWrapsCleanly(t *testing.T) {
	f := NewFilter()
	for i := int64(1); i <= 5*window; i++ {
		if s := f.Check("a", 1, i); s != New {
			t.Fatalf("seq %d: %v", i, s)
		}
		f.Confirm("a", 1, i)
		if s := f.Check("a", 1, i); s != Seen {
			t.Fatalf("seq %d not remembered: %v", i, s)
		}
	}
}
