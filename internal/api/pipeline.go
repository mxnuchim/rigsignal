package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

// The only Prometheus queries this service will run.
var numbers = map[string]string{
	"sent":            `sum(rate(sim_readings_sent_total[30s]))`,
	"checked":         `sum(rate(ingest_confirmed_total[30s]))`,
	"stored":          `sum(rate(writer_rows_committed_total[30s]))`,
	"analysed":        `sum(rate(detector_readings_total[30s]))`,
	"delayP50":        `histogram_quantile(0.5, sum by (le) (rate(pipeline_delay_seconds_bucket[1m])))`,
	"delayP95":        `histogram_quantile(0.95, sum by (le) (rate(pipeline_delay_seconds_bucket[1m])))`,
	"queueBytes":      `rabbitmq_queue_messages_bytes{queue="q.storage"}`,
	"setAside":        `rabbitmq_queue_messages{queue="q.dead"}`,
	"dropped":         `mosquitto_sys{name="dropped"}`,
	"held":            `mosquitto_sys{name="stored"}`,
	"repeats":         `sum(increase(ingest_duplicates_total[1h])) + sum(increase(writer_rows_repeated_total[1h]))`,
	"markedBad":       `sum(increase(ingest_quality_total{quality="bad"}[1h]))`,
	"late":            `sum(increase(ingest_late_total[1h]))`,
	"detectorBehind":  `detector_behind_seconds`,
	"databaseRetries": `sum(increase(writer_db_retries_total[5m]))`,
}
var history = []string{"sent", "stored", "delayP50", "delayP95"}

func (s *Server) prom(ctx context.Context, path string, v url.Values, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.Prometheus+path+"?"+v.Encode(), nil)
	if err != nil {
		return err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("prometheus: %s", res.Status)
	}
	return json.NewDecoder(res.Body).Decode(out)
}

func number(v any) *float64 {
	t, _ := v.(string)
	f, err := strconv.ParseFloat(t, 64)
	if err != nil || f != f || f > 1e300 || f < -1e300 { // NaN and Inf mean "no data"
		return nil
	}
	return &f
}

func (s *Server) pipeline(r *http.Request) (any, error) {
	ctx, now := r.Context(), s.Now()
	var mu sync.Mutex
	var wg sync.WaitGroup
	var failed error
	note := func(err error) {
		if err != nil {
			mu.Lock()
			failed = err
			mu.Unlock()
		}
	}
	current := map[string]*float64{}
	for name, q := range numbers {
		wg.Go(func() {
			var res struct {
				Data struct{ Result []struct{ Value [2]any } }
			}
			err := s.prom(ctx, "/api/v1/query", url.Values{"query": {q}}, &res)
			note(err)
			if err == nil && len(res.Data.Result) > 0 {
				v := number(res.Data.Result[0].Value[1])
				mu.Lock()
				current[name] = v
				mu.Unlock()
			}
		})
	}
	const step, points = 15 * time.Second, 120
	start := now.Truncate(step).Add(-(points - 1) * step)
	lines := map[string][]*float64{}
	for _, name := range history {
		lines[name] = make([]*float64, points)
		wg.Go(func() {
			var res struct {
				Data struct{ Result []struct{ Values [][2]any } }
			}
			err := s.prom(ctx, "/api/v1/query_range", url.Values{"query": {numbers[name]}, "step": {"15"},
				"start": {strconv.FormatInt(start.Unix(), 10)}, "end": {strconv.FormatInt(start.Add((points-1)*step).Unix(), 10)}}, &res)
			note(err)
			if err != nil || len(res.Data.Result) == 0 {
				return
			}
			for _, v := range res.Data.Result[0].Values {
				t, _ := v[0].(float64)
				if i := int((int64(t) - start.Unix()) / 15); i >= 0 && i < points {
					lines[name][i] = number(v[1])
				}
			}
		})
	}
	type svc struct {
		Name string `json:"name"`
		Up   bool   `json:"up"`
	}
	services := []svc{}
	wg.Go(func() {
		var res struct {
			Data struct {
				Result []struct {
					Metric map[string]string
					Value  [2]any
				}
			}
		}
		err := s.prom(ctx, "/api/v1/query", url.Values{"query": {"sort_by_label(up, \"job\")"}}, &res)
		if err != nil { // older or stricter Prometheus: order does not matter enough to fail
			err = s.prom(ctx, "/api/v1/query", url.Values{"query": {"up"}}, &res)
		}
		note(err)
		for _, x := range res.Data.Result {
			v := number(x.Value[1])
			services = append(services, svc{x.Metric["job"], v != nil && *v == 1})
		}
	})
	wg.Wait()
	if failed != nil {
		return nil, fmt.Errorf("metrics: %w", failed)
	}
	return map[string]any{"at": now, "current": current, "services": services,
		"history": map[string]any{"start": start.UnixMilli(), "stepMs": step.Milliseconds(), "lines": lines}}, nil
}

// performance passes on measured results. Nothing here is typed by hand.
func (s *Server) performance(*http.Request) (any, error) {
	out := map[string]json.RawMessage{}
	b, err := os.ReadFile(filepath.Join(s.ResultsDir, "summary.json"))
	if err != nil {
		return nil, err
	}
	return out, json.Unmarshal(b, &out)
}
