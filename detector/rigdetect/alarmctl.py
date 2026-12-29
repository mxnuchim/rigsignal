"""Operator commands: list, ack and shelve alarms."""

import argparse
import os

import psycopg


def main():
    ap = argparse.ArgumentParser(prog="alarmctl")
    sub = ap.add_subparsers(dest="action", required=True)
    sub.add_parser("list")
    for name in ("ack", "shelve"):
        p = sub.add_parser(name)
        p.add_argument("key")
        p.add_argument("--who", required=True)
        if name == "shelve":
            p.add_argument("--minutes", type=int, required=True, help="up to 720; shelving always ends")
    a = ap.parse_args()
    with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True) as db:
        if a.action == "list":
            rows = db.execute("SELECT priority, state, key, message, to_char(raised_at, 'YYYY-MM-DD HH24:MI:SS'), shelved_until IS NOT NULL FROM alarms"
                              " WHERE state <> 'normal' ORDER BY array_position(ARRAY['high','medium','low'], priority), raised_at DESC").fetchall()
            for prio, state, key, text, at, shelved in rows:
                print(f"{prio:7} {'shelved' if shelved else state:15} {key:22} {at}  {text}")
            print(f"{len(rows)} open")
            return
        if not db.execute("SELECT 1 FROM alarms WHERE key = %s AND state <> 'normal'", (a.key,)).fetchone():
            raise SystemExit(f"no open alarm with key {a.key}")
        db.execute("INSERT INTO alarm_commands (key, action, seconds, who) VALUES (%s, %s, %s, %s)",
                   (a.key, a.action, getattr(a, "minutes", 0) * 60, a.who))
        print("sent")


if __name__ == "__main__":
    main()
