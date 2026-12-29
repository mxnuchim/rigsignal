CREATE EXTENSION IF NOT EXISTS timescaledb;
--;
CREATE TABLE IF NOT EXISTS sensors (
  id      integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  station text NOT NULL,
  pump    text NOT NULL,
  signal  text NOT NULL,
  UNIQUE (station, pump, signal)
);
--;
CREATE TABLE IF NOT EXISTS readings (
  ts        timestamptz NOT NULL,
  sensor_id integer     NOT NULL,
  value     double precision,
  quality   smallint    NOT NULL CHECK (quality BETWEEN 0 AND 2),
  reasons   smallint    NOT NULL,
  boot      bigint      NOT NULL,
  seq       bigint      NOT NULL,
  pub_ts    timestamptz NOT NULL,
  ingest_ts timestamptz NOT NULL
);
--;
SELECT create_hypertable('readings', by_range('ts', INTERVAL '1 hour'), create_default_indexes => false, if_not_exists => true);
--;
-- Also the guarantee against duplicates.
CREATE UNIQUE INDEX IF NOT EXISTS readings_sensor_ts ON readings (sensor_id, ts DESC);
--;
ALTER TABLE readings SET (timescaledb.compress, timescaledb.compress_segmentby = 'sensor_id', timescaledb.compress_orderby = 'ts DESC');
--;
SELECT add_compression_policy('readings', INTERVAL '1 day', if_not_exists => true);
--;
SELECT add_retention_policy('readings', INTERVAL '30 days', if_not_exists => true);
--;
CREATE MATERIALIZED VIEW IF NOT EXISTS readings_1m WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
  SELECT time_bucket('1 minute', ts) AS bucket, sensor_id,
         avg(value) FILTER (WHERE quality = 0) AS avg, min(value) FILTER (WHERE quality = 0) AS min,
         max(value) FILTER (WHERE quality = 0) AS max, count(*) AS n, count(*) FILTER (WHERE quality = 2) AS bad
  FROM readings GROUP BY 1, 2 WITH NO DATA;
--;
SELECT add_continuous_aggregate_policy('readings_1m', start_offset => INTERVAL '2 hours', end_offset => INTERVAL '2 minutes', schedule_interval => INTERVAL '1 minute', if_not_exists => true);
--;
-- One row per alarm, updated through its life.
CREATE TABLE IF NOT EXISTS alarms (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key           text NOT NULL,
  station       text NOT NULL,
  pump          text,
  signals       text[] NOT NULL DEFAULT '{}',
  verdict       text NOT NULL,
  priority      text NOT NULL,
  message       text NOT NULL,
  state         text NOT NULL,
  raised_at     timestamptz NOT NULL,
  acked_at      timestamptz,
  acked_by      text,
  cleared_at    timestamptz,
  shelved_until timestamptz,
  shelved_by    text
);
--;
CREATE INDEX IF NOT EXISTS alarms_open ON alarms (key) WHERE state <> 'normal';
--;
CREATE TABLE IF NOT EXISTS alarm_journal (
  at       timestamptz NOT NULL,
  key      text NOT NULL,
  alarm_id bigint,
  event    text NOT NULL,
  detail   text NOT NULL DEFAULT ''
);
--;
CREATE INDEX IF NOT EXISTS alarm_journal_at ON alarm_journal (at DESC);
--;
-- Operator actions, picked up by the detector, which owns alarm state.
CREATE TABLE IF NOT EXISTS alarm_commands (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  key     text NOT NULL,
  action  text NOT NULL CHECK (action IN ('ack', 'shelve')),
  seconds integer NOT NULL DEFAULT 0,
  who     text NOT NULL,
  done    boolean NOT NULL DEFAULT false
);
