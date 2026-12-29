// Command record saves the API's own answers as files, for the hosted demo that
// has no pipeline behind it. Run it right after loading history (make recording).
// With -pipeline it saves only the data-health page, from a running stack.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"rigsignal/internal/api"
	"rigsignal/internal/env"
)

const days, half = 7, 12 * time.Hour

var scale = map[string]float64{"pressure": 1000, "flow": 100, "temperature": 100, "vibration": 1000}

type line struct{ Avg, Min, Max, Bad []*float64 }

// packed holds whole numbers, each as the change from the one before, which is
// a quarter of the size. null means no usable reading.
type packed struct {
	Scale float64         `json:"scale"`
	Avg   []*int          `json:"avg"`
	Min   map[int]float64 `json:"min"` // only where it differs from avg
	Max   map[int]float64 `json:"max"`
	Bad   map[int]float64 `json:"bad"`
}

func main() {
	out := flag.String("out", "web/recorded/recording", "folder to write")
	keep := flag.Duration("keep", 10*time.Minute, "with -pipeline: how much recent history to save")
	live := flag.String("pipeline", "", "address of a running app, to save its data-health page")
	flag.Parse()
	time.Local = time.UTC // saved times do not depend on this machine
	must(os.MkdirAll(*out, 0o755))
	if *live != "" {
		res, err := http.Get(*live + "/api/pipeline")
		must(err)
		defer res.Body.Close()
		b, err := io.ReadAll(res.Body)
		must(err)
		if res.StatusCode != 200 {
			log.Fatalf("%s: %s", res.Status, b)
		}
		b = lastSteps(b, *keep)
		must(os.WriteFile(filepath.Join(*out, "pipeline.json"), b, 0o644))
		return
	}
	db, err := pgxpool.New(context.Background(), env.Str("DATABASE_URL", "postgres://rig:rig-dev-only@localhost:55432/rigsignal"))
	must(err)
	defer db.Close()
	var end time.Time
	must(db.QueryRow(context.Background(), "SELECT max(ts) FROM readings").Scan(&end))
	h := (&api.Server{DB: db, ResultsDir: "results", Now: func() time.Time { return end }}).Handler()
	get := func(url string, into any) []byte {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "http://localhost"+url, nil))
		if w.Code != 200 {
			log.Fatalf("%s: %d %s", url, w.Code, w.Body)
		}
		if into != nil {
			must(json.Unmarshal(w.Body.Bytes(), into))
		}
		return w.Body.Bytes()
	}
	save := func(name string, v any) {
		b, err := json.Marshal(v)
		must(err)
		must(os.WriteFile(filepath.Join(*out, name), b, 0o644))
	}

	var alarms struct {
		Alarms []struct{ ID int }
		Total  int
	}
	all := get("/api/alarms?size=200", &alarms)
	if len(alarms.Alarms) != alarms.Total {
		log.Fatalf("%d alarms do not fit in one page", alarms.Total)
	}
	details := map[int]json.RawMessage{}
	for _, a := range alarms.Alarms {
		details[a.ID] = get(fmt.Sprintf("/api/alarms/%d", a.ID), nil)
	}
	var pumps struct {
		Pumps []struct{ Station, Pump string }
	}
	get("/api/pumps", &pumps)
	pages := map[string]json.RawMessage{}
	for _, p := range pumps.Pumps {
		pages[p.Station+"/"+p.Pump] = get("/api/pumps/"+p.Station+"/"+p.Pump, nil)
	}
	save("core.json", map[string]any{"at": end, "overview": json.RawMessage(get("/api/overview", nil)), "alarms": json.RawMessage(all),
		"alarmDetails": details, "pumps": pages, "performance": json.RawMessage(get("/api/performance", nil))})

	from := end.Truncate(time.Minute).Add(time.Minute - days*24*time.Hour)
	for _, p := range pumps.Pumps {
		whole := map[string]*line{}
		for at := from; at.Before(end); at = at.Add(half) {
			var part struct {
				StepMs  int
				Signals map[string]line
			}
			get(fmt.Sprintf("/api/series?station=%s&pump=%s&from=%s&to=%s", p.Station, p.Pump, at.Format(time.RFC3339), at.Add(half).Format(time.RFC3339)), &part)
			if part.StepMs != 60000 {
				log.Fatalf("expected one-minute steps, got %d ms", part.StepMs)
			}
			for sg, l := range part.Signals {
				w := whole[sg]
				if w == nil {
					w = &line{}
					whole[sg] = w
				}
				w.Avg, w.Min, w.Max, w.Bad = append(w.Avg, l.Avg...), append(w.Min, l.Min...), append(w.Max, l.Max...), append(w.Bad, l.Bad...)
			}
		}
		res := map[string]packed{}
		for sg, l := range whole {
			k := packed{Scale: scale[sg], Min: map[int]float64{}, Max: map[int]float64{}, Bad: map[int]float64{}}
			last := 0
			for i, v := range l.Avg {
				if v == nil {
					k.Avg = append(k.Avg, nil)
				} else {
					n := int(math.Round(*v * k.Scale))
					d := n - last
					last = n
					k.Avg = append(k.Avg, &d)
				}
				if v != nil && math.Abs(*l.Min[i]-*v) > 1e-9 {
					k.Min[i] = math.Round(*l.Min[i]*1000) / 1000
				}
				if v != nil && math.Abs(*l.Max[i]-*v) > 1e-9 {
					k.Max[i] = math.Round(*l.Max[i]*1000) / 1000
				}
				if *l.Bad[i] > 0 {
					k.Bad[i] = *l.Bad[i]
				}
			}
			res[sg] = k
		}
		save("series-"+p.Station+"-"+p.Pump+".json", map[string]any{"start": from.UnixMilli(), "stepMs": 60000, "signals": res})
	}
	log.Printf("saved %d pumps and %d alarms, up to %s", len(pumps.Pumps), alarms.Total, end.Format(time.RFC3339))
}

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

// lastSteps keeps only the newest part of the history, so a recording can leave
// out the time before the stack settled. The page works out the length itself.
func lastSteps(b []byte, keep time.Duration) []byte {
	var p map[string]any
	must(json.Unmarshal(b, &p))
	h := p["history"].(map[string]any)
	step := h["stepMs"].(float64)
	n := int(float64(keep.Milliseconds()) / step)
	for name, v := range h["lines"].(map[string]any) {
		line := v.([]any)
		if cut := len(line) - n; cut > 0 {
			h["lines"].(map[string]any)[name] = line[cut:]
			if name == "sent" { // the lines all have the same length
				h["start"] = h["start"].(float64) + float64(cut)*step
			}
		}
	}
	out, err := json.Marshal(p)
	must(err)
	return out
}
