// Package api serves the web app and the data behind it.
//
// It only reads, with one exception: operator actions are added to
// alarm_commands, as alarmctl does. The detector alone changes alarms.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type Server struct {
	DB         *pgxpool.Pool
	Prometheus string
	WebDir     string // the built web app
	ResultsDir string // measured results, from results/
	Now        func() time.Time
}

// problem is an error whose text is safe and useful to show a user.
type problem struct {
	status int
	text   string
}

func (p problem) Error() string { return p.text }

func bad(text string) error { return problem{http.StatusBadRequest, text} }

type handler func(*http.Request) (any, error)

func (s *Server) Handler() http.Handler {
	if s.Now == nil {
		s.Now = time.Now
	}
	mux := http.NewServeMux()
	for path, h := range map[string]handler{
		"GET /api/overview":               s.overview,
		"GET /api/pumps":                  s.pumps,
		"GET /api/pumps/{station}/{pump}": s.pump,
		"GET /api/stations":               s.stations,
		"GET /api/series":                 s.series,
		"GET /api/alarms":                 s.alarms,
		"GET /api/alarms/{id}":            s.alarm,
		"POST /api/alarms/{id}/ack":       s.acknowledge,
		"POST /api/alarms/{id}/shelve":    s.shelve,
		"GET /api/pipeline":               s.pipeline,
		"GET /api/performance":            s.performance,
	} {
		mux.HandleFunc(path, serve(h))
	}
	mux.HandleFunc("/api/", serve(func(*http.Request) (any, error) { return nil, problem{http.StatusNotFound, "Not found"} }))
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok\n")) })
	mux.HandleFunc("/", s.web)
	return guard(mux)
}

func serve(h handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
		defer cancel()
		out, err := h(r.WithContext(ctx))
		status := http.StatusOK
		var p problem
		switch {
		case errors.As(err, &p):
			status, out = p.status, map[string]string{"error": p.text}
		case err != nil:
			if r.Context().Err() == nil { // not just a browser that went away
				log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
			}
			status, out = http.StatusServiceUnavailable, map[string]string{"error": "The data store is not answering"}
		case r.Method == http.MethodPost:
			status = http.StatusAccepted
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(status)
		json.NewEncoder(w).Encode(out)
	}
}

// guard refuses requests that did not come from this app's own pages. There is
// no sign-in, so without it any website open in the same browser could act.
func guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if host != "localhost" && host != "127.0.0.1" && host != "api" {
			http.Error(w, "unknown host", http.StatusMisdirectedRequest)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			site := r.Header.Get("Sec-Fetch-Site")
			if (site != "" && site != "same-origin") || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
				http.Error(w, "cross-site request refused", http.StatusForbidden)
				return
			}
		}
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

// web serves files, and index.html for any page address inside the app.
func (s *Server) web(w http.ResponseWriter, r *http.Request) {
	name := filepath.Join(s.WebDir, filepath.Clean("/"+r.URL.Path))
	if st, err := os.Stat(name); err == nil && !st.IsDir() {
		if strings.HasPrefix(r.URL.Path, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		http.ServeFile(w, r, name)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/assets/") {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeFile(w, r, filepath.Join(s.WebDir, "index.html"))
}
