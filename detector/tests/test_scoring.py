"""Runs the scoring path on a few minutes of data. Needs bin/simulator (make build)."""

import pytest

from rigdetect import scoring


@pytest.mark.skipif(not (scoring.ROOT / "bin" / "simulator").exists(), reason="simulator not built")
def test_replay_and_score(tmp_path, monkeypatch):
    monkeypatch.setattr(scoring, "RUNS", tmp_path)
    scoring.simulate("commission", 1, 0.05, False)
    settings = [scoring.candidates()["rules"][0], scoring.candidates()["ewma"][0]]
    runs = [scoring.replay((("quiet", 2, 0.01, False), settings))]
    s = scoring.score(runs, 1)
    assert s["pump_days"] == pytest.approx(0.5) and not (tmp_path / "quiet" / "data.bin").exists()


def test_alarm_matches_only_its_own_fault():
    truth = [dict(kind="stuck", station=1, pump=12, start=100, end=200)]
    alarm = lambda **k: dict(cfg=0, station=1, pump=12, at=160, first="sensor", final="sensor", priority="low", signals=[1]) | k
    s = scoring.score([("a", 50, truth, [alarm(), alarm(pump=13), alarm(at=9000)]), ("b", 50, [], [])], 0)
    assert s["kinds"]["stuck"]["found"] == 1 and s["false_all"] == 2
