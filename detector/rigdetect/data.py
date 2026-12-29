"""Reads the simulator's file format and learns what normal looks like."""

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

SIGNALS = ("pressure", "flow", "temperature", "vibration")
PRESSURE, FLOW, TEMPERATURE, VIBRATION = range(4)
# Physical range of each instrument. Must match internal/msg/msg.go.
RANGE_LO = np.array([0.0, 0.0, -20.0, 0.0])
RANGE_HI = np.array([16.0, 250.0, 150.0, 50.0])


def load(directory):
    """Returns (header, array[tick, pump, signal]) without reading it all into memory."""
    path = Path(directory) / "data.bin"
    with open(path, "rb") as f:
        header = json.loads(f.readline())
        offset = f.tell()
    pumps = header["stations"] * header["pumps_per_station"]
    return header, np.memmap(path, "<f4", "r", offset).reshape(-1, pumps, 4)


@dataclass
class Baseline:
    """Learned from fault-free commissioning data. Holds no simulator constants."""

    per_station: int
    mean: np.ndarray  # [pump, signal]
    coef: np.ndarray  # [pump, signal, regressor]
    sigma_min: np.ndarray  # spread of one-minute mean residuals
    sigma_step: np.ndarray  # spread of second-to-second change
    lo: np.ndarray  # range seen during commissioning
    hi: np.ndarray

    def tile(self, n):
        """n copies side by side, to try n settings in one pass."""
        r = lambda a: np.concatenate([a] * n)
        return Baseline(self.per_station, *(r(getattr(self, k)) for k in ("mean", "coef", "sigma_min", "sigma_step", "lo", "hi")))


def regressors(x, mean, per_station):
    """What the station is doing now: the median pump's flow and temperature.

    One bad pump in ten hardly moves a median, so it cannot hide itself.
    x is [..., pump, signal]; the result is [..., pump, 4].
    """
    shape = x.shape[:-2] + (-1, per_station)
    flow = np.median((x[..., FLOW] / mean[:, FLOW]).reshape(shape), axis=-1)
    temp = np.median((x[..., TEMPERATURE] - mean[:, TEMPERATURE]).reshape(shape), axis=-1)
    f = np.stack([np.ones_like(flow), flow, flow * flow, temp], axis=-1)
    return np.repeat(f, per_station, axis=-2)


def fit(x, per_station, every=1):
    x = np.asarray(x, dtype=float)
    x = x[: len(x) - len(x) % max(1, 60 // every)]
    x = np.where(np.isnan(x), np.nanmean(x, axis=0), x)  # rare dropped readings
    mean = x.mean(axis=0)
    ref = regressors(x, mean, per_station)
    pumps = x.shape[1]
    coef = np.empty((pumps, 4, 4))
    resid = np.empty_like(x)
    for p in range(pumps):
        c, *_ = np.linalg.lstsq(ref[:, p], x[:, p], rcond=None)
        coef[p] = c.T
        resid[:, p] = x[:, p] - ref[:, p] @ c
    n = max(1, 60 // every)
    minute = resid.reshape(-1, n, pumps, 4).mean(axis=1)
    level = x.reshape(-1, n, pumps, 4).mean(axis=1)
    return Baseline(per_station, mean, coef, minute.std(axis=0), np.diff(x, axis=0).std(axis=0), level.min(axis=0), level.max(axis=0))
