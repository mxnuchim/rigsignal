package rmq

import (
	"testing"
	"time"

	"rigsignal/internal/msg"
)

func collect(size int, linger time.Duration, items ...Item) []Item {
	in, out := make(chan Item), make(chan Item, 100)
	go Pack(in, out, size, linger)
	for _, it := range items {
		in <- it
	}
	close(in)
	var got []Item
	for it := range out {
		got = append(got, it)
	}
	return got
}

func TestPackKeepsOrderAndConfirmsEveryReading(t *testing.T) {
	safe := ""
	item := func(key, body string) Item {
		return Item{Key: key, Body: []byte(body), OnSafe: func() { safe += body }}
	}
	r, s := msg.KeyReading, msg.KeyStatus
	got := collect(2, time.Hour, item(r, "a"), item(r, "b"), item(r, "c"), item(s, "down"), item(r, "d"))
	want := []string{"a\nb", "c", "down", "d"}
	if len(got) != len(want) {
		t.Fatalf("got %d messages, want %d", len(got), len(want))
	}
	for i, it := range got {
		if string(it.Body) != want[i] {
			t.Errorf("message %d is %q, want %q", i, it.Body, want[i])
		}
		if safe != "" && i == 0 {
			t.Error("a reading was called safe before its message was confirmed")
		}
		it.OnSafe()
	}
	if safe != "abcdownd" {
		t.Errorf("confirmed %q", safe)
	}
	if count(got) != 5 {
		t.Errorf("count = %d, want 5", count(got))
	}
}

func TestPackDoesNotHoldAPartMessage(t *testing.T) {
	in, out := make(chan Item), make(chan Item, 1)
	go Pack(in, out, 100, 5*time.Millisecond)
	defer close(in)
	in <- Item{Key: msg.KeyReading, Body: []byte("a"), OnSafe: func() {}}
	select {
	case it := <-out:
		if string(it.Body) != "a" {
			t.Errorf("got %q", it.Body)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("a single reading was never sent on")
	}
}
