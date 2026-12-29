package store

import (
	"errors"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

func TestIsolatesOnlyPoisonRows(t *testing.T) {
	var stored, dead []int
	insert := func(r []int) (int64, error) {
		if slices.Contains(r, 13) || slices.Contains(r, 77) {
			return 0, &pgconn.PgError{Code: "23514"}
		}
		stored = append(stored, r...)
		return int64(len(r)), nil
	}
	rows := make([]int, 100)
	for i := range rows {
		rows[i] = i
	}
	n, err := InsertIsolating(rows, insert, func(r int, _ error) error { dead = append(dead, r); return nil })
	if err != nil || n != 98 || !slices.Equal(dead, []int{13, 77}) {
		t.Fatalf("n=%d dead=%v err=%v", n, dead, err)
	}
}

func TestOutageNeverDeadLetters(t *testing.T) {
	for _, outage := range []error{errors.New("connection refused"), &pgconn.PgError{Code: "57P01"}, &pgconn.PgError{Code: "53100"}} {
		_, err := InsertIsolating([]int{1, 2, 3}, func([]int) (int64, error) { return 0, outage },
			func(int, error) error { t.Fatal("good data was dead-lettered"); return nil })
		if err == nil {
			t.Fatal("outage was hidden")
		}
	}
}
