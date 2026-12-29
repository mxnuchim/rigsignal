import numpy as np
import pytest

from rigdetect.alarms import ACKED, HIGH, RETURNED, AlarmManager, Condition, conditions
from rigdetect.data import FLOW, PRESSURE, TEMPERATURE, VIBRATION, fit
from rigdetect.engine import Engine, Settings

PUMPS = 10


def plant(ticks, seed):
    """A small station written independently of the Go simulator."""
    r = np.random.default_rng(seed)
    t = np.arange(ticks)[:, None]
    load = 0.75 + 0.15 * np.sin(t / 3000) + 0.002 * r.standard_normal((ticks, PUMPS))
    x = np.empty((ticks, PUMPS, 4))
    x[..., PRESSURE] = 6 * (1.25 - 0.35 * load**2) + 0.02 * r.standard_normal(load.shape)
    x[..., FLOW] = 100 * load + 0.5 * r.standard_normal(load.shape)
    x[..., TEMPERATURE] = 50 + 15 * load + 0.15 * r.standard_normal(load.shape)
    x[..., VIBRATION] = 1 + load + 0.04 * r.standard_normal(load.shape)
    return x


BASE = fit(plant(20000, 1), PUMPS)


def play(x, settings=Settings()):
    engine, manager, events = Engine(BASE, settings), AlarmManager(PUMPS), []
    for t, row in enumerate(x):
        c, _ = conditions(engine.step(row), PUMPS)
        events += manager.update(t, c)
    return events


def raised(events):
    return {e.alarm.key: e.alarm for e in events if e.kind == "raised"}


def test_normal_day_is_quiet():
    assert play(plant(12000, 2)) == []


def test_lost_station_is_one_alarm():
    x = plant(900, 3)
    x[300:600] = np.nan
    assert list(raised(play(x))) == ["S01#link"]


def test_everything_silent_is_one_alarm_about_the_pipeline():
    ev = Engine(BASE.tile(5), Settings()).step(plant(1, 3)[0].repeat(5, axis=0))
    ev.missing[:] = True
    out, suppressed = conditions(ev, PUMPS)
    assert list(out) == ["ALL#data"] and suppressed == 200


def test_one_silent_sensor_and_one_silent_pump():
    x = plant(900, 3)
    x[300:600, 2, FLOW] = np.nan
    x[300:600, 5] = np.nan
    got = raised(play(x))
    assert set(got) == {"S01/P03/flow", "S01/P06#link"}
    assert {a.cond.verdict for a in got.values()} == {"connection"}


@pytest.mark.parametrize("value,why", [(-999.0, "impossible"), (60.0, "brief spike")])
def test_spike_is_a_sensor_fault(value, why):
    x = plant(900, 4)
    x[500:502, 1, FLOW] = value
    got = raised(play(x))
    assert list(got) == ["S01/P02/flow"]
    assert why in got["S01/P02/flow"].cond.message


def test_stuck_sensor_does_not_alarm_again_when_freed():
    x = plant(4000, 5)
    x[500:2500, 4, PRESSURE] = x[500, 4, PRESSURE]
    got = raised(play(x))
    assert list(got) == ["S01/P05/pressure"] and "frozen" in got["S01/P05/pressure"].cond.message


def test_single_signal_drift_blames_the_sensor():
    x = plant(9000, 6)
    x[1000:, 0, TEMPERATURE] += np.linspace(0, 10, 8000)
    a = raised(play(x))["S01/P01"]
    assert a.cond.verdict == "sensor" and a.cond.priority == "low"


def test_linked_drift_blames_the_pump_and_upgrades_one_alarm():
    x = plant(9000, 7)
    ramp = np.linspace(0, 1, 8000)
    x[1000:, 0, VIBRATION] += 1.5 * ramp
    x[1000:, 0, TEMPERATURE] += 10 * np.clip((ramp - 0.3) / 0.7, 0, 1)
    ev = play(x)
    a = raised(ev)
    assert list(a) == ["S01/P01"]
    assert a["S01/P01"].first_verdict == "undetermined"  # vibration leads, so not dismissed
    assert a["S01/P01"].cond.verdict == "equipment" and a["S01/P01"].cond.priority == HIGH
    assert [e.kind for e in ev].count("upgraded") == 1


def cond(**k):
    return Condition(0, 0, "sensor", "low", frozenset([1]), "m", **k)


def test_delays_stop_chatter():
    m, ev = AlarmManager(PUMPS), []
    for t in range(200):  # flickers every 5 s
        ev += m.update(t, {"k": cond(on_delay=10, off_delay=30)} if t % 10 < 5 else {})
    assert ev == []
    for t in range(200, 400):  # present, with 5 s gaps
        ev += m.update(t, {} if t % 50 < 5 else {"k": cond(on_delay=10, off_delay=30)})
    assert [e.kind for e in ev] == ["raised"]


def test_states_acknowledge_and_shelve():
    m = AlarmManager(PUMPS)
    m.update(0, {"k": cond(off_delay=5)})
    for t in range(1, 10):
        m.update(t, {})
    assert m.open["k"].state == RETURNED  # nobody saw it, so it stays visible
    assert [e.kind for e in m.acknowledge(10, "k", "ola")] == ["acknowledged", "normal"] and not m.open

    m.update(20, {"k": cond(off_delay=5)})
    m.acknowledge(21, "k")
    assert m.open["k"].state == ACKED
    m.shelve(22, "k", 10**9)
    assert m.open["k"].shelved_until == 22 + 12 * 3600  # shelving always ends
    for t in range(23, 30):
        ev = m.update(t, {})
        if ev:
            assert ev[0].kind == "normal"
    assert not m.open
