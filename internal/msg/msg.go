// Package msg defines the wire formats shared by the simulator, ingest and writer.
package msg

import (
	"fmt"
	"strings"
)

// Signals in fixed order. The index is used by the simulator's file format.
var Signals = [4]string{"pressure", "flow", "temperature", "vibration"}

// Range is the physical range of an instrument. Values outside it are impossible.
type Range struct{ Lo, Hi float64 }

var Ranges = map[string]Range{
	"pressure":    {0, 16},    // bar
	"flow":        {0, 250},   // m3/h
	"temperature": {-20, 150}, // degC
	"vibration":   {0, 50},    // mm/s RMS
}

// Reading is what a station gateway publishes: one value from one sensor.
type Reading struct {
	Station string   `json:"st"`
	Pump    string   `json:"pu"`
	Signal  string   `json:"sg"`
	TS      int64    `json:"ts"`  // when measured, ms since epoch
	Pub     int64    `json:"pub"` // when the gateway sent it, ms since epoch
	Boot    int64    `json:"boot"`
	Seq     int64    `json:"seq"`
	Value   *float64 `json:"v"` // nil when the gateway has no value
}

func (r *Reading) Sensor() string { return r.Station + "/" + r.Pump + "/" + r.Signal }

// Quality follows the OPC idea of good, uncertain and bad.
type Quality int16

const (
	Good Quality = iota
	Uncertain
	Bad
)

// Reasons is a bit mask explaining the quality flag.
type Reasons int16

const (
	MissingValue Reasons = 1 << iota
	OutOfRange
	FutureClock
	Late // information only: does not change quality
)

// Enriched is a reading after ingest has checked it.
type Enriched struct {
	Reading
	Quality Quality `json:"q"`
	Reasons Reasons `json:"r"`
	Ingest  int64   `json:"ing"`
}

// Status reports a station link going up or down.
type Status struct {
	Station string `json:"st"`
	Online  bool   `json:"online"`
	TS      int64  `json:"ts"`
}

const TopicRoot = "rigsignal/v1"

func DataTopic(st, pu, sg string) string {
	return fmt.Sprintf("%s/%s/%s/%s/data", TopicRoot, st, pu, sg)
}
func StatusTopic(st string) string { return TopicRoot + "/" + st + "/status" }

// ParseDataTopic returns the station, pump and signal named by a data topic.
func ParseDataTopic(t string) (st, pu, sg string, ok bool) {
	p := strings.Split(t, "/")
	if len(p) != 6 || p[5] != "data" {
		return "", "", "", false
	}
	return p[2], p[3], p[4], true
}

// RabbitMQ names.
const (
	Exchange     = "rigsignal"
	KeyReading   = "reading"
	KeyStatus    = "status"
	KeyDead      = "dead"
	QueueStorage = "q.storage"
	QueueDetect  = "q.detect"
	QueueDead    = "q.dead"
)
