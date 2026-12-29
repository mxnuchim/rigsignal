package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type alarm struct {
	ID           int64      `json:"id"`
	Key          string     `json:"key"`
	Station      string     `json:"station"` // "ALL" when most stations are silent
	Pump         *string    `json:"pump"`
	Signals      []string   `json:"signals"`
	Verdict      string     `json:"verdict"`
	Priority     string     `json:"priority"`
	Message      string     `json:"message"`
	State        string     `json:"state"`
	RaisedAt     time.Time  `json:"raisedAt"`
	AckedAt      *time.Time `json:"ackedAt"`
	AckedBy      *string    `json:"ackedBy"`
	ClearedAt    *time.Time `json:"clearedAt"`
	ShelvedUntil *time.Time `json:"shelvedUntil"`
	ShelvedBy    *string    `json:"shelvedBy"`
}

const alarmCols = `id, key, station, pump, signals, verdict, priority, message, state, raised_at, acked_at, acked_by, cleared_at, shelved_until, shelved_by`
const byPriority = `array_position(ARRAY['high','medium','low'], priority)`

func (s *Server) openAlarms(ctx context.Context) ([]alarm, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+alarmCols+` FROM alarms WHERE state <> 'normal' ORDER BY `+byPriority+`, raised_at DESC`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[alarm])
}

var (
	priorities = []string{"high", "medium", "low"}
	verdicts   = []string{"equipment", "undetermined", "sensor", "connection"}
	sorts      = map[string]string{"raised": "raised_at", "priority": byPriority, "station": "station, pump", "duration": "coalesce(cleared_at, now()) - raised_at"}
)

// filter turns the query string into SQL. Only values go in as arguments, and
// only words from the lists above go in as text.
func filter(r *http.Request, now time.Time) (where string, args []any, order string, page, size int, err error) {
	q := r.URL.Query()
	var parts []string
	add := func(sql string, v any) {
		args = append(args, v)
		parts = append(parts, fmt.Sprintf(sql, len(args)))
	}
	switch q.Get("state") {
	case "", "all":
	case "open":
		parts = append(parts, "state <> 'normal'")
	case "closed":
		parts = append(parts, "state = 'normal'")
	default:
		return "", nil, "", 0, 0, bad("Unknown alarm state")
	}
	for name, allowed := range map[string][]string{"priority": priorities, "verdict": verdicts} {
		if v := list(q.Get(name)); v != nil {
			for _, x := range v {
				if !slices.Contains(allowed, x) {
					return "", nil, "", 0, 0, bad("Unknown " + name)
				}
			}
			add(name+" = ANY($%d)", v)
		}
	}
	if v := q.Get("station"); v != "" {
		add("station = $%d", v)
	}
	if v := q.Get("pump"); v != "" {
		add("(pump = $%d OR pump IS NULL)", v)
	}
	if v := strings.TrimSpace(q.Get("q")); v != "" {
		if len(v) > 100 {
			return "", nil, "", 0, 0, bad("The search is too long")
		}
		// Every word must appear somewhere.
		for _, w := range strings.Fields(v) {
			add("strpos(lower(station || ' ' || coalesce(pump, '') || ' ' || message || ' ' || verdict), lower($%d)) > 0", w)
		}
	}
	if q.Get("from") != "" || q.Get("to") != "" {
		a, b, err := period(q.Get("from"), q.Get("to"), now)
		if err != nil {
			return "", nil, "", 0, 0, err
		}
		// Any alarm active during the period, not only those raised in it.
		add("raised_at < $%d", b)
		add("(state <> 'normal' OR coalesce(cleared_at, raised_at) >= $%d)", a)
	}
	if len(parts) > 0 {
		where = " WHERE " + strings.Join(parts, " AND ")
	}
	col, ok := sorts[q.Get("sort")]
	if q.Get("sort") == "" {
		col, ok = sorts["raised"], true
	}
	if !ok {
		return "", nil, "", 0, 0, bad("Unknown sort order")
	}
	dir := "DESC"
	if q.Get("dir") == "asc" {
		dir = "ASC"
	}
	order = " ORDER BY " + strings.ReplaceAll(col, "station, pump", "station "+dir+", pump") + " " + dir + ", id DESC"
	page, size = 1, 25
	for name, p := range map[string]*int{"page": &page, "size": &size} {
		if v := q.Get(name); v != "" {
			if *p, err = strconv.Atoi(v); err != nil || *p < 1 || *p > 100000 {
				return "", nil, "", 0, 0, bad("The " + name + " is not valid")
			}
		}
	}
	return where, args, order, page, min(size, 200), nil
}

func (s *Server) alarms(r *http.Request) (any, error) {
	where, args, order, page, size, err := filter(r, s.Now())
	if err != nil {
		return nil, err
	}
	var total int
	if err := s.DB.QueryRow(r.Context(), "SELECT count(*) FROM alarms"+where, args...).Scan(&total); err != nil {
		return nil, err
	}
	rows, err := s.DB.Query(r.Context(), "SELECT "+alarmCols+" FROM alarms"+where+order+fmt.Sprintf(" LIMIT %d OFFSET %d", size, (page-1)*size), args...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[alarm])
	return map[string]any{"alarms": some(out), "total": total, "page": page, "size": size}, err
}

func (s *Server) find(r *http.Request) (alarm, error) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		return alarm{}, bad("The alarm number is not valid")
	}
	rows, err := s.DB.Query(r.Context(), "SELECT "+alarmCols+" FROM alarms WHERE id = $1", id)
	if err != nil {
		return alarm{}, err
	}
	a, err := pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[alarm])
	if err == pgx.ErrNoRows {
		return a, problem{http.StatusNotFound, "There is no such alarm"}
	}
	return a, err
}

func (s *Server) alarm(r *http.Request) (any, error) {
	a, err := s.find(r)
	if err != nil {
		return nil, err
	}
	type step struct {
		At     time.Time `json:"at"`
		Event  string    `json:"event"`
		Detail string    `json:"detail"`
	}
	rows, err := s.DB.Query(r.Context(), `SELECT at, event, detail FROM alarm_journal WHERE alarm_id = $1 ORDER BY at`, a.ID)
	if err != nil {
		return nil, err
	}
	steps, err := pgx.CollectRows(rows, pgx.RowToStructByPos[step])
	if err != nil {
		return nil, err
	}
	var before int
	err = s.DB.QueryRow(r.Context(), `SELECT count(*) FROM alarms WHERE key = $1 AND id <> $2 AND raised_at < $3 AND raised_at > $3 - interval '7 days'`, a.Key, a.ID, a.RaisedAt).Scan(&before)
	return map[string]any{"alarm": a, "timeline": some(steps), "sameInWeekBefore": before}, err
}

type order struct {
	Who     string `json:"who"`
	Minutes int    `json:"minutes"`
}

func (s *Server) command(r *http.Request, action string, check func(alarm, order) error) (any, error) {
	var o order
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&o); err != nil {
		return nil, bad("The request could not be read")
	}
	o.Who = strings.TrimSpace(o.Who)
	if o.Who == "" || len(o.Who) > 60 {
		return nil, bad("Enter your name, up to 60 characters")
	}
	a, err := s.find(r)
	if err != nil {
		return nil, err
	}
	if a.State == "normal" {
		return nil, problem{http.StatusConflict, "This alarm is already closed"}
	}
	if err := check(a, o); err != nil {
		return nil, err
	}
	_, err = s.DB.Exec(r.Context(), `INSERT INTO alarm_commands (key, action, seconds, who) VALUES ($1, $2, $3, $4)`, a.Key, action, o.Minutes*60, o.Who)
	return map[string]string{"status": "sent"}, err
}

func (s *Server) acknowledge(r *http.Request) (any, error) {
	return s.command(r, "ack", func(a alarm, _ order) error {
		if a.State == "acknowledged" {
			return problem{http.StatusConflict, "Someone has already acknowledged this alarm"}
		}
		return nil
	})
}

func (s *Server) shelve(r *http.Request) (any, error) {
	return s.command(r, "shelve", func(_ alarm, o order) error {
		if o.Minutes < 1 || o.Minutes > 720 { // the detector's own limit
			return bad("Choose between 1 minute and 12 hours")
		}
		return nil
	})
}
