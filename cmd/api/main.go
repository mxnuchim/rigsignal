// Command api serves the RigSignal web app and its data.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"rigsignal/internal/api"
	"rigsignal/internal/env"
)

func main() {
	log.SetFlags(log.LstdFlags | log.LUTC)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	pool, err := pgxpool.New(ctx, env.Str("DATABASE_URL", "postgres://rig:rig-dev-only@localhost:55432/rigsignal"))
	if err != nil {
		log.Fatal(err)
	}
	defer pool.Close()
	s := &api.Server{DB: pool, Prometheus: env.Str("PROMETHEUS_URL", "http://localhost:9090"),
		WebDir: env.Str("WEB_DIR", "web/dist"), ResultsDir: env.Str("RESULTS_DIR", "results")}
	srv := &http.Server{Addr: env.Str("LISTEN_ADDR", "127.0.0.1:8080"), Handler: s.Handler(), ReadHeaderTimeout: 5 * time.Second}
	go func() {
		<-ctx.Done()
		c, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		srv.Shutdown(c)
	}()
	log.Printf("listening on %s", srv.Addr)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
