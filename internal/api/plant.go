package api

import (
	"context"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"rigsignal/internal/msg"
)

// staleAfter matches the detector: silent for 15 s, plus 5 s for late readings.
const staleAfter = 20 * time.Second

type value struct {
	Value   *float64   `json:"value"` // nil when there is no believable value
	At      *time.Time `json:"at"`
	Quality string     `json:"quality"` // good, uncertain, bad, none
}

type pump struct {
	Station    string           `json:"station"`
	Pump       string           `json:"pump"`
	Condition  string           `json:"condition"` // normal, low, medium, high, offline
	Reason     string           `json:"reason"`
	AlarmID    *int64           `json:"alarmId"`
	Signals    map[string]value `json:"signals"`
	LastSeen   *time.Time       `json:"lastSeen"`
	AlarmsWeek int              `json:"alarmsWeek"`
}

var qualities = []string{"good", "uncertain", "bad"}

// fleet returns every pump with its newest values and condition.
func (s *Server) fleet(ctx context.Context) ([]*pump, []alarm, error) {
	now := s.Now()
	rows, err := s.DB.Query(ctx, `SELECT s.station, s.pump, s.signal, r.ts, r.value, r.quality, r.ts > $1 FROM sensors s
		LEFT JOIN LATERAL (SELECT ts, value, quality FROM readings WHERE sensor_id = s.id ORDER BY ts DESC LIMIT 1) r ON true
		ORDER BY 1, 2, 3`, now.Add(-staleAfter))
	if err != nil {
		return nil, nil, err
	}
	var out []*pump
	at := map[string]*pump{}
	var st, pu, sg string
	var ts *time.Time
	var v *float64
	var q *int16
	var fresh *bool
	_, err = pgx.ForEachRow(rows, []any{&st, &pu, &sg, &ts, &v, &q, &fresh}, func() error {
		p := at[st+"/"+pu]
		if p == nil {
			p = &pump{Station: st, Pump: pu, Condition: "normal", Signals: map[string]value{}}
			at[st+"/"+pu] = p
			out = append(out, p)
		}
		x := value{Quality: "none", At: ts}
		if fresh != nil && *fresh {
			x.Quality = qualities[*q]
			if *q != 2 {
				x.Value = v
			}
		}
		p.Signals[sg] = x
		if ts != nil && (p.LastSeen == nil || ts.After(*p.LastSeen)) {
			p.LastSeen = ts
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	for _, p := range out {
		if p.LastSeen == nil || now.Sub(*p.LastSeen) > staleAfter {
			p.Condition, p.Reason = "offline", "No data arriving"
		}
	}
	open, err := s.openAlarms(ctx)
	if err != nil {
		return nil, nil, err
	}
	rank := map[string]int{"normal": 0, "low": 1, "medium": 2, "high": 3, "offline": 4}
	for _, a := range open {
		if a.State == "returned" { // already cleared, waiting to be acknowledged
			continue
		}
		for _, p := range out {
			if p.Station != a.Station || (a.Pump != nil && *a.Pump != p.Pump) {
				continue
			}
			if rank[a.Priority] > rank[p.Condition] || (p.AlarmID == nil && p.Condition == "offline") {
				if p.Condition != "offline" {
					p.Condition = a.Priority
				}
				p.Reason, p.AlarmID = a.Message, &a.ID
			}
		}
	}
	counts, err := s.DB.Query(ctx, `SELECT station, pump, count(*)::int FROM alarms WHERE pump IS NOT NULL AND raised_at > $1 GROUP BY 1, 2`, now.AddDate(0, 0, -7))
	if err != nil {
		return nil, nil, err
	}
	var n int
	_, err = pgx.ForEachRow(counts, []any{&st, &pu, &n}, func() error {
		if p := at[st+"/"+pu]; p != nil {
			p.AlarmsWeek = n
		}
		return nil
	})
	return out, open, err
}

func (s *Server) pumps(r *http.Request) (any, error) {
	list, _, err := s.fleet(r.Context())
	return map[string]any{"at": s.Now(), "pumps": some(list)}, err
}

// some makes an empty list encode as [] and not null.
func some[T any](x []T) []T {
	if x == nil {
		return []T{}
	}
	return x
}

type station struct {
	Station  string     `json:"station"`
	Online   bool       `json:"online"`
	LastSeen *time.Time `json:"lastSeen"`
	Pumps    []*pump    `json:"pumps"`
	Flow     *float64   `json:"flow"`     // m3/h, sum of believable readings
	Counted  int        `json:"flowFrom"` // pumps in that sum
}

func group(list []*pump) []*station {
	var out []*station
	for _, p := range list {
		if len(out) == 0 || out[len(out)-1].Station != p.Station {
			out = append(out, &station{Station: p.Station})
		}
		st := out[len(out)-1]
		st.Pumps = append(st.Pumps, p)
		if p.LastSeen != nil && (st.LastSeen == nil || p.LastSeen.After(*st.LastSeen)) {
			st.LastSeen = p.LastSeen
		}
		st.Online = st.Online || p.Condition != "offline"
		if f := p.Signals["flow"].Value; f != nil {
			if st.Flow == nil {
				st.Flow = new(float64)
			}
			*st.Flow += *f
			st.Counted++
		}
	}
	return some(out)
}

func (s *Server) stations(r *http.Request) (any, error) {
	list, _, err := s.fleet(r.Context())
	return map[string]any{"at": s.Now(), "stations": group(list)}, err
}

func (s *Server) overview(r *http.Request) (any, error) {
	ctx, now := r.Context(), s.Now()
	list, open, err := s.fleet(ctx)
	if err != nil {
		return nil, err
	}
	var day, before int
	err = s.DB.QueryRow(ctx, `SELECT count(*) FILTER (WHERE raised_at > $1), count(*) FILTER (WHERE raised_at <= $1 AND raised_at > $2)
		FROM alarms`, now.Add(-24*time.Hour), now.Add(-48*time.Hour)).Scan(&day, &before)
	if err != nil {
		return nil, err
	}
	var since *time.Time
	if err = s.DB.QueryRow(ctx, `SELECT min(ts) FROM readings`).Scan(&since); err != nil {
		return nil, err
	}
	type bar struct {
		Day      time.Time `json:"day"` // start of a 24-hour block ending now
		High     int       `json:"high"`
		Medium   int       `json:"medium"`
		Low      int       `json:"low"`
		Previous int       `json:"previous"` // the same block, a week earlier
	}
	bars := make([]bar, 7)
	for i := range bars {
		bars[i].Day = now.Add(time.Duration(i-7) * 24 * time.Hour)
	}
	rows, err := s.DB.Query(ctx, `SELECT floor(extract(epoch FROM $1::timestamptz - raised_at) / 86400)::int, priority, count(*)::int FROM alarms
		WHERE raised_at > $1::timestamptz - interval '14 days' AND raised_at <= $1 GROUP BY 1, 2`, now)
	if err != nil {
		return nil, err
	}
	var ago, n int
	var prio string
	if _, err = pgx.ForEachRow(rows, []any{&ago, &prio, &n}, func() error {
		if ago >= 7 {
			bars[max(0, 13-ago)].Previous += n
			return nil
		}
		b := &bars[6-ago]
		switch prio {
		case "high":
			b.High = n
		case "medium":
			b.Medium = n
		default:
			b.Low = n
		}
		return nil
	}); err != nil {
		return nil, err
	}
	type event struct {
		At       time.Time `json:"at"`
		AlarmID  *int64    `json:"alarmId"`
		Event    string    `json:"event"`
		Detail   string    `json:"detail"`
		Station  string    `json:"station"`
		Pump     *string   `json:"pump"`
		Message  string    `json:"message"`
		Priority string    `json:"priority"`
	}
	rows, err = s.DB.Query(ctx, `SELECT j.at, j.alarm_id, j.event, j.detail, a.station, a.pump, a.message, a.priority
		FROM alarm_journal j JOIN alarms a ON a.id = j.alarm_id ORDER BY j.at DESC LIMIT 8`)
	if err != nil {
		return nil, err
	}
	events, err := pgx.CollectRows(rows, pgx.RowToStructByPos[event])
	if err != nil {
		return nil, err
	}
	return map[string]any{"at": now, "dataSince": since, "stations": group(list), "openAlarms": some(open), "alarms24h": day, "alarmsPrevious24h": before,
		"alarmsByDay": bars, "events": some(events)}, nil
}

var stationName, pumpName = regexp.MustCompile(`^S\d{2,3}$`), regexp.MustCompile(`^P\d{2,3}$`)

func (s *Server) pump(r *http.Request) (any, error) {
	st, pu := r.PathValue("station"), r.PathValue("pump")
	list, open, err := s.fleet(r.Context())
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(list, func(p *pump) bool { return p.Station == st && p.Pump == pu })
	if i < 0 {
		return nil, problem{http.StatusNotFound, "There is no pump " + st + " " + pu}
	}
	open = slices.DeleteFunc(open, func(a alarm) bool { return a.Station != st || (a.Pump != nil && *a.Pump != pu) })
	type span struct {
		Low   *float64 `json:"low"`
		High  *float64 `json:"high"`
		Hours float64  `json:"hours"`
	}
	typical := map[string]span{}
	rows, err := s.DB.Query(r.Context(), `SELECT signal, percentile_cont(0.025) WITHIN GROUP (ORDER BY avg), percentile_cont(0.975) WITHIN GROUP (ORDER BY avg), count(avg) / 60.0
		FROM readings_1m JOIN sensors ON id = sensor_id WHERE station = $1 AND pump = $2 AND bucket > $3 GROUP BY 1`, st, pu, s.Now().AddDate(0, 0, -7))
	if err != nil {
		return nil, err
	}
	var sg string
	var x span
	if _, err = pgx.ForEachRow(rows, []any{&sg, &x.Low, &x.High, &x.Hours}, func() error { typical[sg] = x; return nil }); err != nil {
		return nil, err
	}
	return map[string]any{"at": s.Now(), "pump": list[i], "openAlarms": some(open), "typical": typical}, nil
}

// line is one signal on a regular time grid. nil means nothing usable arrived.
type line struct {
	Avg []*float64 `json:"avg"`
	Min []*float64 `json:"min"`
	Max []*float64 `json:"max"`
	Bad []int      `json:"bad"` // readings marked bad in that step
}

const maxPoints = 720

// stepFor picks the grid: one second for short spans, else whole minutes.
func stepFor(span time.Duration, raw bool) time.Duration {
	if raw && span <= maxPoints*time.Second*2 {
		return time.Duration(max(1, int(span.Seconds()+maxPoints-1)/maxPoints)) * time.Second
	}
	return time.Duration(max(1, int(span.Minutes()+maxPoints-1)/maxPoints)) * time.Minute
}

func (s *Server) series(r *http.Request) (any, error) {
	q := r.URL.Query()
	st, pu := q.Get("station"), q.Get("pump")
	total := pu == "" // whole station: only flow can be added up
	if !stationName.MatchString(st) || (!total && !pumpName.MatchString(pu)) {
		return nil, bad("Unknown station or pump")
	}
	from, to, err := period(q.Get("from"), q.Get("to"), s.Now())
	if err != nil {
		return nil, err
	}
	if !total {
		// Loaded history holds one reading a minute, so one-second steps may be mostly empty.
		if step := stepFor(to.Sub(from), true); step < time.Minute {
			lines, filled, err := s.lines(r.Context(), `SELECT signal, floor(extract(epoch FROM ts - $3::timestamptz) / $5)::int, avg(value) FILTER (WHERE quality < 2),
				min(value) FILTER (WHERE quality < 2), max(value) FILTER (WHERE quality < 2), (count(*) FILTER (WHERE quality = 2))::int
				FROM readings JOIN sensors ON id = sensor_id WHERE station = $1 AND pump = $2 AND ts >= $3 AND ts < $4 GROUP BY 1, 2`, st, pu, from, to, step)
			if err != nil || filled > 0.25 {
				return grid(from, step, lines), err
			}
		}
	}
	step := stepFor(to.Sub(from), false)
	from = from.Truncate(time.Minute)
	sql := `SELECT signal, floor(extract(epoch FROM bucket - $3::timestamptz) / $5)::int, avg(avg), min(min), max(max), sum(bad)::int
		FROM readings_1m JOIN sensors ON id = sensor_id WHERE station = $1 AND pump = $2 AND bucket >= $3 AND bucket < $4 GROUP BY 1, 2`
	if total {
		sql = `WITH m AS (SELECT bucket, sum(avg) AS f, count(avg) AS n FROM readings_1m JOIN sensors ON id = sensor_id
			WHERE station = $1 AND $2 = '' AND signal = 'flow' AND bucket >= $3 AND bucket < $4 GROUP BY 1),
			size AS (SELECT count(*) AS n FROM sensors WHERE station = $1 AND signal = 'flow')
			SELECT 'flow', floor(extract(epoch FROM bucket - $3::timestamptz) / $5)::int, avg(f), min(f), max(f), 0
			FROM m, size WHERE m.n >= 0.9 * size.n GROUP BY 2`
	}
	lines, _, err := s.lines(r.Context(), sql, st, pu, from, to, step)
	return grid(from, step, lines), err
}

func grid(from time.Time, step time.Duration, lines map[string]*line) any {
	return map[string]any{"start": from.UnixMilli(), "stepMs": step.Milliseconds(), "signals": lines}
}

func (s *Server) lines(ctx context.Context, sql, st, pu string, from, to time.Time, step time.Duration) (map[string]*line, float64, error) {
	n := int((to.Sub(from) + step - 1) / step)
	out := map[string]*line{}
	for _, sg := range msg.Signals {
		if pu == "" && sg != "flow" {
			continue
		}
		out[sg] = &line{make([]*float64, n), make([]*float64, n), make([]*float64, n), make([]int, n)}
	}
	rows, err := s.DB.Query(ctx, sql, st, pu, from, to, step.Seconds())
	if err != nil {
		return nil, 0, err
	}
	var sg string
	var i, badN, seen int
	var a, lo, hi *float64
	_, err = pgx.ForEachRow(rows, []any{&sg, &i, &a, &lo, &hi, &badN}, func() error {
		if l := out[sg]; l != nil && i >= 0 && i < n {
			l.Avg[i], l.Min[i], l.Max[i], l.Bad[i] = a, lo, hi, badN
			seen++
		}
		return nil
	})
	return out, float64(seen) / float64(max(1, n*len(out))), err
}

// period reads a time range, limited to 31 days.
func period(from, to string, now time.Time) (time.Time, time.Time, error) {
	b := now
	var err error
	if to != "" {
		if b, err = time.Parse(time.RFC3339, to); err != nil {
			return b, b, bad("The end time is not valid")
		}
	}
	a := b.Add(-24 * time.Hour)
	if from != "" {
		if a, err = time.Parse(time.RFC3339, from); err != nil {
			return a, b, bad("The start time is not valid")
		}
	}
	switch {
	case !a.Before(b):
		return a, b, bad("The start must be before the end")
	case b.Sub(a) > 31*24*time.Hour:
		return a, b, bad("Choose 31 days or less")
	}
	return a, b, nil
}

func list(v string) []string {
	if v == "" {
		return nil
	}
	return strings.Split(v, ",")
}
