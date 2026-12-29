package main

import (
	"fmt"
	"testing"
	"time"

	"rigsignal/internal/msg"
)

func TestCheck(t *testing.T) {
	now := time.UnixMilli(1_800_000_000_000)
	body := func(ageS int, v string) string {
		return fmt.Sprintf(`{"st":"S01","pu":"P01","sg":"pressure","ts":%d,"pub":1,"boot":1,"seq":5,"v":%s}`, now.UnixMilli()-int64(ageS)*1000, v)
	}
	topic := msg.DataTopic("S01", "P01", "pressure")
	cases := []struct {
		name, topic, body string
		q                 msg.Quality
		r                 msg.Reasons
		err               string
	}{
		{"good", topic, body(0, "6.1"), msg.Good, 0, ""},
		{"edge of range", topic, body(0, "16"), msg.Good, 0, ""},
		{"impossible", topic, body(0, "-999"), msg.Bad, msg.OutOfRange, ""},
		{"no value", topic, body(0, "null"), msg.Bad, msg.MissingValue, ""},
		{"late keeps its quality", topic, body(60, "6.1"), msg.Good, msg.Late, ""},
		{"clock ahead", topic, body(-60, "6.1"), msg.Uncertain, msg.FutureClock, ""},
		{"clock ahead stays bad", topic, body(-60, "99"), msg.Bad, msg.FutureClock | msg.OutOfRange, ""},
		{"not json", topic, "{", 0, 0, "json"},
		{"wrong topic", msg.DataTopic("S02", "P01", "pressure"), body(0, "6"), 0, 0, "identity"},
		{"far future", topic, body(-90000, "6"), 0, 0, "fields"},
	}
	for _, c := range cases {
		e, err := check(c.topic, []byte(c.body), now)
		if c.err != "" {
			if err == nil || err.Error() != c.err {
				t.Errorf("%s: want error %q, got %v", c.name, c.err, err)
			}
			continue
		}
		if err != nil || e.Quality != c.q || e.Reasons != c.r {
			t.Errorf("%s: got %+v %v", c.name, e, err)
		}
	}
}
