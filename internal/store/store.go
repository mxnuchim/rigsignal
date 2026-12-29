// Package store writes batches of readings to TimescaleDB.
package store

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"rigsignal/internal/msg"
)

//go:embed schema.sql
var schema string

type Store struct {
	Pool *pgxpool.Pool
	ids  map[string]int32
}

func New(pool *pgxpool.Pool) *Store { return &Store{pool, map[string]int32{}} }

func (s *Store) Migrate(ctx context.Context) error {
	for _, q := range strings.Split(schema, "--;") {
		if _, err := s.Pool.Exec(ctx, q); err != nil {
			return fmt.Errorf("%w in: %s", err, strings.TrimSpace(q))
		}
	}
	return nil
}

// Poison reports whether the database refused the data itself, so trying the
// same rows again can never work. Anything else is an outage.
func Poison(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && (strings.HasPrefix(pg.Code, "22") || strings.HasPrefix(pg.Code, "23"))
}

func (s *Store) resolve(ctx context.Context, rows []*msg.Enriched) error {
	var st, pu, sg []string
	asked := map[string]bool{}
	for _, r := range rows {
		k := r.Sensor()
		if _, ok := s.ids[k]; !ok && !asked[k] {
			asked[k] = true
			st, pu, sg = append(st, r.Station), append(pu, r.Pump), append(sg, r.Signal)
		}
	}
	if len(st) == 0 {
		return nil
	}
	if _, err := s.Pool.Exec(ctx, `INSERT INTO sensors (station, pump, signal)
		SELECT * FROM unnest($1::text[], $2::text[], $3::text[]) ON CONFLICT DO NOTHING`, st, pu, sg); err != nil {
		return err
	}
	res, err := s.Pool.Query(ctx, `SELECT s.id, s.station, s.pump, s.signal FROM sensors s
		JOIN unnest($1::text[], $2::text[], $3::text[]) AS w(a, b, c) ON s.station = a AND s.pump = b AND s.signal = c`, st, pu, sg)
	if err != nil {
		return err
	}
	var id int32
	var a, b, c string
	_, err = pgx.ForEachRow(res, []any{&id, &a, &b, &c}, func() error { s.ids[a+"/"+b+"/"+c] = id; return nil })
	return err
}

// Insert stores a batch in one transaction and returns how many rows were new.
func (s *Store) Insert(ctx context.Context, rows []*msg.Enriched) (int64, error) {
	if err := s.resolve(ctx, rows); err != nil {
		return 0, err
	}
	n := len(rows)
	ts, pub, ing := make([]time.Time, n), make([]time.Time, n), make([]time.Time, n)
	id, val := make([]int32, n), make([]*float64, n)
	q, rs := make([]int16, n), make([]int16, n)
	boot, seq := make([]int64, n), make([]int64, n)
	for i, r := range rows {
		ts[i], pub[i], ing[i] = time.UnixMilli(r.TS), time.UnixMilli(r.Pub), time.UnixMilli(r.Ingest)
		id[i], val[i] = s.ids[r.Sensor()], r.Value
		q[i], rs[i], boot[i], seq[i] = int16(r.Quality), int16(r.Reasons), r.Boot, r.Seq
	}
	tag, err := s.Pool.Exec(ctx, `INSERT INTO readings (ts, sensor_id, value, quality, reasons, boot, seq, pub_ts, ingest_ts)
		SELECT * FROM unnest($1::timestamptz[], $2::int[], $3::float8[], $4::smallint[], $5::smallint[],
		                     $6::bigint[], $7::bigint[], $8::timestamptz[], $9::timestamptz[])
		ON CONFLICT (sensor_id, ts) DO NOTHING`, ts, id, val, q, rs, boot, seq, pub, ing)
	return tag.RowsAffected(), err
}

// InsertIsolating stores what it can. Rows the database refuses are handed to
// bad, found by halving the batch. An outage error is returned unchanged.
func InsertIsolating[T any](rows []T, insert func([]T) (int64, error), bad func(T, error) error) (int64, error) {
	if len(rows) == 0 {
		return 0, nil
	}
	n, err := insert(rows)
	if err == nil || !Poison(err) {
		return n, err
	}
	if len(rows) == 1 {
		return 0, bad(rows[0], err)
	}
	mid := len(rows) / 2
	a, err := InsertIsolating(rows[:mid], insert, bad)
	if err != nil {
		return a, err
	}
	b, err := InsertIsolating(rows[mid:], insert, bad)
	return a + b, err
}
