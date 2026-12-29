//go:build integration

// Package integration breaks parts of the running pipeline and counts exactly
// which readings were lost, by comparing the simulator's ledger with the database.
package integration

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
)

const (
	stations  = 50 // 10x normal traffic, so plenty is in flight when things break
	seconds   = 45
	breakAt   = 15 * time.Second
	downAtMin = 5 * time.Second
)

type stack struct {
	t       *testing.T
	project string
	dir     string
	env     []string
}

func (s *stack) run(args ...string) (string, error) {
	cmd := exec.Command("docker", append([]string{"compose", "-p", s.project, "-f", "../../compose.yaml", "-f", "compose.test.yaml"}, args...)...)
	cmd.Env = append(os.Environ(), s.env...)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func (s *stack) must(args ...string) string {
	s.t.Helper()
	out, err := s.run(args...)
	if err != nil {
		s.t.Fatalf("docker compose %v: %v\n%s", args, err, out)
	}
	return out
}

func (s *stack) sql(q string) string {
	return s.must("exec", "-T", "timescaledb", "psql", "-U", "rig", "rigsignal", "--csv", "-t", "-c", q)
}

func (s *stack) metric(service, port, name string) float64 {
	out, _ := s.run("exec", "-T", service, "wget", "-qO-", "http://127.0.0.1:"+port+"/metrics")
	m := regexp.MustCompile(`(?m)^` + name + ` (\S+)$`).FindStringSubmatch(out)
	if m == nil {
		return -1
	}
	v, _ := strconv.ParseFloat(m[1], 64)
	return v
}

func (s *stack) queue(name string) int {
	out, _ := s.run("exec", "-T", "rabbitmq", "rabbitmqctl", "-q", "list_queues", "name", "messages", "--no-table-headers")
	for _, l := range strings.Split(out, "\n") {
		if f := strings.Fields(l); len(f) == 2 && f[0] == name {
			n, _ := strconv.Atoi(f[1])
			return n
		}
	}
	return -1
}

type result struct {
	Scenario     string  `json:"scenario"`
	RatePerS     int     `json:"readings_per_second"`
	Sent         int64   `json:"sent"`
	Stored       int64   `json:"stored"`
	Lost         int64   `json:"lost"`
	Unacked      int64   `json:"never_accepted_by_mqtt_broker"`
	Invented     int64   `json:"stored_but_never_sent"`
	DupSent      int64   `json:"duplicates_sent"`
	Republished  float64 `json:"republished_after_failure"`
	DBRepeats    float64 `json:"repeats_removed_by_database"`
	WindowDups   float64 `json:"repeats_removed_by_ingest"`
	DeadLettered int     `json:"dead_lettered"`
	DownSeconds  float64 `json:"outage_seconds"`
}

func start(t *testing.T, name string, env ...string) *stack {
	dir, err := filepath.Abs("../../runs/test-" + name)
	if err != nil {
		t.Fatal(err)
	}
	os.MkdirAll(dir, 0o755)
	os.Remove(filepath.Join(dir, "live", "ledger.json"))
	s := &stack{t: t, project: "rigtest-" + name, dir: dir, env: append([]string{
		"RUN_DIR=" + dir, fmt.Sprint("STATIONS=", stations), fmt.Sprint("SECONDS_TO_RUN=", seconds), "FAULTS=none"}, env...)}
	t.Cleanup(func() {
		if t.Failed() {
			out, _ := s.run("logs", "--tail", "15")
			t.Log(out)
		}
		s.run("down", "-v", "-t", "5")
	})
	s.run("down", "-v", "-t", "2")
	s.must("up", "-d", "--wait", "mosquitto", "rabbitmq", "timescaledb", "writer", "ingest")
	s.must("up", "-d", "--no-deps", "simulator")
	return s
}

// finish waits for the simulator to end and the queue to drain, then compares.
func (s *stack) finish(name string, down time.Duration) result {
	s.t.Helper()
	led := filepath.Join(s.dir, "live", "ledger.json")
	s.await("simulator to finish", 180*time.Second, func() bool { _, err := os.Stat(led); return err == nil })
	last := ""
	s.await("pipeline to drain", 120*time.Second, func() bool {
		now := strings.TrimSpace(s.sql("select count(*) from readings"))
		idle := now == last && s.queue("q.storage") == 0
		last = now
		time.Sleep(time.Second)
		return idle
	})

	var l struct {
		Sent    int64              `json:"sent"`
		DupSent int64              `json:"duplicates_sent"`
		Dropped map[string][]int64 `json:"dropped"`
		Unacked map[string][]int64 `json:"unacked"`
		Last    map[string]int64   `json:"last"`
	}
	b, _ := os.ReadFile(led)
	if err := json.Unmarshal(b, &l); err != nil {
		s.t.Fatal(err)
	}
	rows, err := csv.NewReader(strings.NewReader(s.sql("select station||'/'||pump||'/'||signal, seq from readings join sensors on id = sensor_id"))).ReadAll()
	if err != nil {
		s.t.Fatal(err)
	}
	stored := map[string]map[int64]bool{}
	for _, r := range rows {
		if stored[r[0]] == nil {
			stored[r[0]] = map[int64]bool{}
		}
		n, _ := strconv.ParseInt(r[1], 10, 64)
		stored[r[0]][n] = true
	}
	r := result{Scenario: name, RatePerS: stations * 40, Sent: l.Sent, Stored: int64(len(rows)), DupSent: l.DupSent, DownSeconds: down.Seconds()}
	var expected int64
	for sensor, end := range l.Last {
		skip := map[int64]bool{}
		for _, n := range l.Dropped[sensor] {
			skip[n] = true
			if stored[sensor][n] {
				r.Invented++
			}
		}
		r.Unacked += int64(len(l.Unacked[sensor]))
		for n := int64(1); n <= end; n++ {
			if skip[n] {
				continue
			}
			expected++
			if !stored[sensor][n] {
				r.Lost++
			}
		}
	}
	if expected != l.Sent {
		s.t.Fatalf("ledger disagrees with itself: %d expected, %d sent", expected, l.Sent)
	}
	r.Republished = s.metric("ingest", "2111", "ingest_publish_retries_total")
	r.WindowDups = s.metric("ingest", "2111", "ingest_duplicates_total")
	r.DBRepeats = s.metric("writer", "2112", "writer_rows_repeated_total")
	r.DeadLettered = s.queue("q.dead")
	out, _ := json.MarshalIndent(r, "", "  ")
	s.t.Logf("%s", out)
	if err := os.WriteFile("../../results/loss-"+name+".json", append(out, '\n'), 0o644); err != nil {
		s.t.Fatal(err)
	}
	return r
}

func (s *stack) await(what string, limit time.Duration, ok func() bool) {
	s.t.Helper()
	for end := time.Now().Add(limit); time.Now().Before(end); time.Sleep(500 * time.Millisecond) {
		if ok() {
			return
		}
	}
	s.t.Fatalf("timed out waiting for %s", what)
}

func (s *stack) wantNoLoss(r result) {
	s.t.Helper()
	if r.Lost != 0 || r.Invented != 0 || r.Stored != r.Sent {
		s.t.Errorf("lost %d of %d, %d stored that were never sent", r.Lost, r.Sent, r.Invented)
	}
}

func TestRabbitMQGracefulRestart(t *testing.T) {
	t.Parallel()
	s := start(t, "graceful")
	time.Sleep(breakAt)
	at := time.Now()
	s.must("restart", "rabbitmq")
	s.must("up", "-d", "--no-recreate", "--wait", "rabbitmq")
	s.wantNoLoss(s.finish("graceful", time.Since(at)))
}

// kill freezes RabbitMQ for two seconds, as an overloaded host would, then kills
// it. Without the freeze a kill rarely catches a message in flight, and the
// control cannot show a loss.
func (s *stack) kill() time.Duration {
	at := time.Now()
	s.must("pause", "rabbitmq")
	time.Sleep(2 * time.Second)
	s.must("kill", "-s", "KILL", "rabbitmq")
	time.Sleep(downAtMin)
	s.must("start", "rabbitmq")
	s.must("up", "-d", "--no-recreate", "--wait", "rabbitmq")
	return time.Since(at)
}

func TestRabbitMQKilled(t *testing.T) {
	t.Parallel()
	s := start(t, "killed")
	time.Sleep(breakAt)
	s.wantNoLoss(s.finish("killed", s.kill()))
}

// The control shows the test can see loss. Without it a zero proves nothing.
func TestControlWithoutConfirmsLosesData(t *testing.T) {
	t.Parallel()
	s := start(t, "control", "INGEST_UNSAFE=true")
	time.Sleep(breakAt)
	if r := s.finish("control", s.kill()); r.Lost == 0 {
		t.Error("control lost nothing, so this test cannot detect loss")
	}
}

func TestDatabaseOutageAndPoisonMessages(t *testing.T) {
	t.Parallel()
	s := start(t, "database")
	time.Sleep(10 * time.Second)
	at := time.Now()
	s.must("kill", "-s", "KILL", "timescaledb")
	time.Sleep(downAtMin)
	s.must("start", "timescaledb")
	s.must("up", "-d", "--no-recreate", "--wait", "timescaledb")
	down := time.Since(at)

	// One message that is not JSON, one the database refuses, one bad MQTT payload.
	for _, body := range []string{`not json`, `{"st":"S01","pu":"P01","sg":"flow","ts":1,"seq":1,"q":9}`} {
		s.must("exec", "-T", "rabbitmq", "rabbitmqadmin", "--username", "rig", "--password", "rig-dev-only",
			"publish", "message", "--exchange", "rigsignal", "--routing-key", "reading", "--payload", body)
	}
	s.must("exec", "-T", "mosquitto", "mosquitto_pub", "-q", "1", "-t", "rigsignal/v1/S01/P01/flow/data", "-m", "{broken")
	r := s.finish("database", down)
	s.wantNoLoss(r)
	if r.DeadLettered != 3 {
		t.Errorf("want exactly the 3 bad messages dead-lettered, got %d", r.DeadLettered)
	}
}
