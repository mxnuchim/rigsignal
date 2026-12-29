import numpy as np
import orjson

from rigdetect.live import WAIT_S, Assembler, parse


def reading(second, v=1.0, pump="P01", signal="flow"):
    return {"st": "S01", "pu": pump, "sg": signal, "ts": second * 1000 + 250, "v": v}


def test_out_of_order_readings_land_in_their_own_second():
    a = Assembler(1, 2)
    for s in (100, 103, 101, 102, 106):
        assert a.add(reading(s, v=float(s)))
    got = [a.due(0, 0) for _ in range(3)]
    assert [g[0] for g in got[:2]] == [100, 101] and got[2] is None  # 102 may still get data
    assert got[0][1][0, 1] == 100.0 and np.isnan(got[0][1][1]).all()
    assert not a.add(reading(100))  # too late


def test_backlog_is_not_mistaken_for_silence():
    a = Assembler(1, 2)
    a.add(reading(100))
    assert a.due(now=5000, idle_s=0) is None  # far behind, but data is still flowing
    assert a.due(now=100 + WAIT_S + 2, idle_s=3)[0] == 100  # truly quiet: use the clock


def test_unknown_pump_is_ignored():
    assert not Assembler(1, 2).add(reading(1, pump="P09"))


def test_a_message_holds_one_reading_or_many():
    one, two = orjson.dumps(reading(1)), orjson.dumps(reading(2))
    assert parse(one) == ([reading(1)], 0)
    assert parse(one + b"\n" + two) == ([reading(1), reading(2)], 0)


def test_unreadable_lines_are_skipped_not_fatal():
    good = orjson.dumps(reading(1))
    assert parse(b"not json") == ([], 1)
    assert parse(good + b"\nnot json\n{}") == ([reading(1)], 2)
