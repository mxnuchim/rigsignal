package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"rigsignal/internal/store"
)

var noon = time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)

func call(s *Server, method, url, body string, head ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://localhost"+url, strings.NewReader(body))
	if method == "POST" {
		r.Header.Set("Content-Type", "application/json")
	}
	for i := 0; i < len(head); i += 2 {
		r.Header.Set(head[i], head[i+1])
	}
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	return w
}

func TestRefusesBadInput(t *testing.T) {
	s := &Server{Now: func() time.Time { return noon }} // no database: none of these may reach it
	for _, url := range []string{
		"/api/alarms?state=nonsense", "/api/alarms?priority=high,urgent", "/api/alarms?verdict=x", "/api/alarms?sort=id%3Bdrop",
		"/api/alarms?page=0", "/api/alarms?page=x", "/api/alarms?q=" + strings.Repeat("a", 101), "/api/alarms?from=yesterday",
		"/api/alarms/abc", "/api/series?station=S1'--&pump=P01", "/api/series?station=S01&pump=nope",
		"/api/series?station=S01&pump=P01&from=2026-12-29T12:00:00Z&to=2026-12-29T11:00:00Z",
		"/api/series?station=S01&pump=P01&from=2026-01-01T00:00:00Z",
	} {
		if w := call(s, "GET", url, ""); w.Code != 400 || !strings.Contains(w.Body.String(), `"error"`) {
			t.Errorf("%s: %d %s", url, w.Code, w.Body)
		}
	}
	for body, url := range map[string]string{`{"who":""}`: "/api/alarms/1/ack", `not json`: "/api/alarms/1/shelve"} {
		if w := call(s, "POST", url, body); w.Code != 400 {
			t.Errorf("%s %s: %d", url, body, w.Code)
		}
	}
}

func TestRefusesOtherSites(t *testing.T) {
	s := &Server{}
	for name, head := range map[string][]string{
		"cross-site": {"Sec-Fetch-Site", "cross-site"},
		"plain form": {"Content-Type", "text/plain"},
	} {
		if w := call(s, "POST", "/api/alarms/1/ack", `{"who":"x"}`, head...); w.Code != 403 {
			t.Errorf("%s: %d", name, w.Code)
		}
	}
	r := httptest.NewRequest("GET", "http://evil.example/api/overview", nil) // DNS rebinding
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusMisdirectedRequest {
		t.Errorf("foreign host: %d", w.Code)
	}
}

func TestServesApp(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "index.html"), []byte("the app"), 0o644)
	s := &Server{WebDir: dir}
	for url, want := range map[string]int{"/": 200, "/app/pumps/S01/P01": 200, "/assets/gone.js": 404, "/api/nothing": 404} {
		if w := call(s, "GET", url, ""); w.Code != want {
			t.Errorf("%s: %d, want %d", url, w.Code, want)
		}
	}
	if w := call(s, "GET", "/../../etc/passwd", ""); strings.Contains(w.Body.String(), "root:") {
		t.Error("served a file outside the web folder")
	}
}

func TestStep(t *testing.T) {
	for _, c := range []struct {
		span time.Duration
		raw  bool
		want time.Duration
	}{{10 * time.Minute, true, time.Second}, {20 * time.Minute, true, 2 * time.Second}, {time.Hour, true, time.Minute},
		{10 * time.Minute, false, time.Minute}, {24 * time.Hour, false, 2 * time.Minute}, {7 * 24 * time.Hour, false, 14 * time.Minute}} {
		got := stepFor(c.span, c.raw)
		if got != c.want || c.span/got > maxPoints {
			t.Errorf("%v raw=%v: %v, want %v", c.span, c.raw, got, c.want)
		}
	}
}

// Needs a database: TEST_DATABASE_URL must name an empty TimescaleDB one.
func TestAgainstDatabase(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	db, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := store.New(db).Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`TRUNCATE readings, alarms, alarm_journal, alarm_commands, sensors RESTART IDENTITY`)
	exec(`INSERT INTO sensors (station, pump, signal) SELECT s, p, g FROM unnest('{S01,S02}'::text[]) s, unnest('{P01,P02}'::text[]) p,
		unnest('{pressure,flow,temperature,vibration}'::text[]) g`)
	// Ten minutes of flow 100 and everything else 5. S02 fell silent a minute ago.
	exec(`INSERT INTO readings SELECT ts, id, CASE WHEN signal = 'flow' THEN 100 ELSE 5 END, 0, 0, 0, 0, ts, ts FROM sensors,
		generate_series($1::timestamptz - interval '10 minutes', $1::timestamptz - interval '1 second', interval '1 second') ts
		WHERE station = 'S01' OR ts < $1::timestamptz - interval '1 minute'`, noon)
	exec(`UPDATE readings SET value = 9999, quality = 2 WHERE ts = $1 AND sensor_id = (SELECT id FROM sensors WHERE station='S01' AND pump='P02' AND signal='pressure')`, noon.Add(-time.Second))
	exec(`INSERT INTO alarms (key, station, pump, verdict, priority, message, state, raised_at, cleared_at) VALUES
		('S01/P01', 'S01', 'P01', 'equipment', 'high', 'Pump fault', 'unacknowledged', $1::timestamptz - interval '5 minutes', NULL),
		('S01/P02', 'S01', 'P02', 'sensor', 'low', 'Old one', 'normal', $1::timestamptz - interval '30 hours', $1::timestamptz - interval '29 hours'),
		('S01/P02/flow', 'S01', 'P02', 'sensor', 'medium', '100% stuck', 'returned', $1::timestamptz - interval '9 days', $1::timestamptz - interval '9 days'),
		('S02#link', 'S02', NULL, 'connection', 'medium', 'Station link lost', 'acknowledged', $1::timestamptz - interval '40 seconds', NULL)`, noon)
	s := &Server{DB: db, Now: func() time.Time { return noon }}
	get := func(url string) (out map[string]any) {
		t.Helper()
		w := call(s, "GET", url, "")
		if w.Code != 200 {
			t.Fatalf("%s: %d %s", url, w.Code, w.Body)
		}
		json.Unmarshal(w.Body.Bytes(), &out)
		return
	}

	want := map[string]string{"S01/P01": "high", "S01/P02": "normal", "S02/P01": "offline", "S02/P02": "offline"}
	for _, x := range get("/api/pumps")["pumps"].([]any) {
		p := x.(map[string]any)
		name := p["station"].(string) + "/" + p["pump"].(string)
		if p["condition"] != want[name] {
			t.Errorf("%s is %v, want %s", name, p["condition"], want[name])
		}
		v := p["signals"].(map[string]any)["pressure"].(map[string]any)
		if name == "S01/P02" && (v["value"] != nil || v["quality"] != "bad") {
			t.Errorf("a bad reading was shown as a value: %v", v)
		}
		if p["condition"] == "offline" && v["value"] != nil {
			t.Errorf("%s: an old value was shown as current", name)
		}
	}

	o := get("/api/overview")
	if o["alarms24h"] != 2.0 || o["alarmsPrevious24h"] != 1.0 || len(o["openAlarms"].([]any)) != 3 {
		t.Errorf("overview: %v / %v / %d open", o["alarms24h"], o["alarmsPrevious24h"], len(o["openAlarms"].([]any)))
	}
	days := o["alarmsByDay"].([]any)
	day := func(i int, k string) any { return days[i].(map[string]any)[k] }
	if day(6, "high") != 1.0 || day(6, "medium") != 1.0 || day(5, "low") != 1.0 || day(4, "previous") != 1.0 {
		t.Errorf("days: %v", days)
	}

	for q, n := range map[string]float64{"": 4, "state=open": 3, "state=closed": 1, "priority=high,low": 2, "station=S01": 3, "pump=P01": 2, "q=pump+fault": 1, "q=100%25": 1,
		"q=s02+link": 1, "q=100%25+link": 0, "from=2026-12-29T00:00:00Z": 3, "from=2026-12-28T06:30:00Z&to=2026-12-28T06:45:00Z": 2} {
		if got := get("/api/alarms?" + q)["total"]; got != n {
			t.Errorf("%q found %v, want %v", q, got, n)
		}
	}
	page := get("/api/alarms?sort=priority&dir=asc&size=1&page=2")
	if a := page["alarms"].([]any); len(a) != 1 || a[0].(map[string]any)["priority"] != "medium" {
		t.Errorf("page 2 by priority: %v", a)
	}

	line := func(url, sg string) []any {
		return get(url)["signals"].(map[string]any)[sg].(map[string]any)["avg"].([]any)
	}
	raw := line("/api/series?station=S01&pump=P02&from=2026-12-29T11:50:00Z&to=2026-12-29T12:00:00Z", "pressure")
	if len(raw) != 600 || raw[0] != 5.0 || raw[599] != nil {
		t.Errorf("one-second series: %d points, first %v, last %v", len(raw), raw[0], raw[599])
	}
	hour := line("/api/series?station=S01&pump=P01&from=2026-12-29T11:00:00Z&to=2026-12-29T12:00:00Z", "flow")
	if len(hour) != 60 || hour[0] != nil || hour[55] != 100.0 {
		t.Errorf("one-minute series: %v", hour)
	}
	if sum := line("/api/series?station=S01&from=2026-12-29T11:00:00Z&to=2026-12-29T12:00:00Z", "flow"); sum[55] != 200.0 {
		t.Errorf("station flow: %v", sum[55])
	}
	if p := get("/api/pumps/S01/P01"); p["typical"].(map[string]any)["flow"].(map[string]any)["low"] != 100.0 {
		t.Errorf("typical range: %v", p["typical"])
	}
	if w := call(s, "GET", "/api/pumps/S09/P01", ""); w.Code != 404 {
		t.Errorf("unknown pump: %d", w.Code)
	}

	for _, c := range []struct {
		url, body string
		want      int
	}{{"/api/alarms/1/ack", `{"who":" Ada "}`, 202}, {"/api/alarms/4/ack", `{"who":"Ada"}`, 409}, {"/api/alarms/2/ack", `{"who":"Ada"}`, 409}, {"/api/alarms/99/ack", `{"who":"Ada"}`, 404},
		{"/api/alarms/1/shelve", `{"who":"Ada","minutes":30}`, 202}, {"/api/alarms/1/shelve", `{"who":"Ada","minutes":721}`, 400}} {
		if w := call(s, "POST", c.url, c.body, "Sec-Fetch-Site", "same-origin"); w.Code != c.want {
			t.Errorf("%s %s: %d %s", c.url, c.body, w.Code, w.Body)
		}
	}
	var got string
	db.QueryRow(ctx, `SELECT string_agg(concat_ws(' ', key, action, seconds, who), '; ' ORDER BY id) FROM alarm_commands`).Scan(&got)
	if got != "S01/P01 ack 0 Ada; S01/P01 shelve 1800 Ada" {
		t.Errorf("commands: %s", got)
	}
}
