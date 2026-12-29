"""Turns one second of readings into evidence about sensors and pumps.

The same code runs live and in scoring. All pumps are processed at once with
numpy, so cost per second hardly depends on the number of pumps.
"""

from dataclasses import dataclass, fields

import numpy as np

from .data import RANGE_HI, RANGE_LO, regressors

STUCK_S = 60  # identical readings before a sensor counts as stuck
MISSING_S = 15  # silence before a sensor counts as missing
SETTLE_S = 6  # a jump lasting longer than this is a real change of level
STEP_HOLD_S = 1800  # how long an unexplained change of level stays interesting
LEVEL_ALPHA = 0.1  # smoothing of the short-term level, about 10 s


@dataclass
class Settings:
    """Thresholds. A value may be one number or one per pump, shaped [pump, 1]."""

    rules: object = True  # fixed limits and rate of change
    ewma: object = False
    cusum: object = True
    limit_margin: object = 0.25  # limits sit this fraction outside the normal span
    jump_sigmas: object = 10.0
    ewma_weight: object = 0.1  # per minute
    ewma_limit: object = 5.0
    cusum_slack: object = 1.0  # in spreads of a one-minute mean
    cusum_limit: object = 30.0

    @staticmethod
    def stack(many, pumps):
        """One Settings holding a block of `pumps` rows for each entry."""
        return Settings(**{f.name: np.concatenate([np.full((pumps, 1), getattr(s, f.name)) for s in many]) for f in fields(Settings)})


class Evidence:
    """Boolean [pump, signal] arrays for the current second."""

    __slots__ = ("impossible", "glitch", "stuck", "missing", "abnormal")


class Engine:
    def __init__(self, baseline, settings):
        self.b, self.s = baseline, settings
        shape = baseline.mean.shape
        z = lambda: np.zeros(shape)
        n = lambda: np.zeros(shape, dtype=np.int32)
        self.last = baseline.mean.copy()  # last believable value
        self.level = np.full(shape, np.nan)
        self.same, self.silent, self.away = n(), n(), n()
        self.step_dir, self.step_age = n(), n()
        self.total, self.count = z(), n()
        self.ewma, self.up, self.down = z(), z(), z()
        self.limit_on = np.zeros(shape, bool)
        self.drift_on = np.zeros(shape, bool)
        span = baseline.hi - baseline.lo
        self.hi = baseline.hi + settings.limit_margin * span
        self.lo = baseline.lo - settings.limit_margin * span
        self.band = 0.1 * span  # deadband
        self.jump = settings.jump_sigmas * baseline.sigma_step
        self.tick = 0

    def step(self, x):
        """x is [pump, signal]; NaN means nothing arrived."""
        s, ev = self.s, Evidence()
        here = ~np.isnan(x)
        ok = here & (x >= RANGE_LO) & (x <= RANGE_HI)
        ev.impossible = here & ~ok
        gap = self.silent > 10  # silent until now
        self.silent = np.where(here, 0, self.silent + 1)
        ev.missing = self.silent >= MISSING_S

        self.same = np.where(ok & (x == self.last), self.same + 1, np.where(here, 0, self.same))
        was_stuck = getattr(self, "stuck", None)
        ev.stuck = self.stuck = self.same >= STUCK_S
        good = ok & ~ev.stuck
        value = np.where(ok, x, self.last)
        self.last = value

        # Jumps: compare with the level of the last few seconds.
        fresh = np.isnan(self.level) | (gap & here)
        if was_stuck is not None:
            fresh |= was_stuck & ~ev.stuck  # a freed sensor jumps back; that is not news
        self.level = np.where(fresh & good, value, self.level)
        off = value - self.level
        jumped = good & (np.abs(off) > self.jump)
        away = np.where(jumped, self.away + 1, np.where(good, 0, self.away))
        ev.glitch = s.rules & good & ~jumped & (self.away > 0)  # came back by itself
        settled = away >= SETTLE_S
        direction = np.sign(np.nan_to_num(off)).astype(np.int32)
        ends = settled & (self.step_dir == -direction) & (self.step_dir != 0)
        self.step_dir = np.where(ends, 0, np.where(settled, direction, self.step_dir))
        self.step_age = np.where(settled, 0, self.step_age + 1)
        self.step_dir = np.where(self.step_age > STEP_HOLD_S, 0, self.step_dir)
        self.away = np.where(settled, 0, away)
        calm = good & ~jumped
        self.level = np.where(settled, value, np.where(calm, self.level + LEVEL_ALPHA * off, self.level))

        # Fixed limits on the short-term level, with a deadband on the way back.
        over = (self.level > self.hi) | (self.level < self.lo)
        inside = (self.level < self.hi - self.band) & (self.level > self.lo + self.band)
        self.limit_on = np.where(good, over | (self.limit_on & ~inside), self.limit_on)

        # Slow drift: difference from expected, averaged over a minute. With
        # rules on, brief jumps are left out so one glitch is not read as drift.
        use = good & ~(s.rules & jumped)
        expect = np.einsum("psr,pr->ps", self.b.coef, regressors(value, self.b.mean, self.b.per_station))
        self.total += np.where(use, value - expect, 0.0)
        self.count += use
        self.tick += 1
        if self.tick % 60 == 0:
            self._minute()

        ev.abnormal = (s.rules & (self.limit_on | (self.step_dir != 0))) | self.drift_on
        ev.abnormal = ev.abnormal & ~ev.stuck & ~ev.missing
        return ev

    def _minute(self):
        s = self.s
        enough = self.count >= 20
        z = np.where(enough, self.total / np.maximum(self.count, 1), 0.0) / self.b.sigma_min
        self.total[:] = 0
        self.count[:] = 0
        self.ewma = np.where(enough, self.ewma + s.ewma_weight * (z - self.ewma), self.ewma)
        cap = 1.5 * s.cusum_limit  # so an alarm can clear soon after a repair
        self.up = np.where(enough, np.clip(self.up + z - s.cusum_slack, 0, cap), self.up)
        self.down = np.where(enough, np.clip(self.down - z - s.cusum_slack, 0, cap), self.down)
        e, c = np.abs(self.ewma), np.maximum(self.up, self.down)
        on = (s.ewma & (e > s.ewma_limit)) | (s.cusum & (c > s.cusum_limit))
        hold = (s.ewma & (e > 0.7 * s.ewma_limit)) | (s.cusum & (c > 0.5 * s.cusum_limit))
        self.drift_on = on | (self.drift_on & hold)
