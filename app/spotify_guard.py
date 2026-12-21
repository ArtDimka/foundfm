"""Spotify request guard shared by every process of one Spotify developer account (stdlib only).

Why: Spotify answers 429 in two ways. A short rate limit (rolling 30-second window, Retry-After of seconds) and,
for Development Mode apps, a quota counted per developer account over about a day: once it is used up, the 429
carries a Retry-After of up to ~24 h (2026: often with "reason": "QUOTA_EXCEEDED"). Retrying, or a second process
that does not know about the block, only adds requests. So every Spotify request of this app goes through one
Guard file (SQLite, shared by cron, tests, tools and clones):

  - pacing: at least `min_gap` seconds between requests and at most `per_window` requests in any `window` seconds,
    across all processes (no bursts);
  - daily budgets: at most `daily_total` budgeted requests in any 24 hours, and per endpoint family
    (`daily_family`, e.g. {"search": 250}); a call over budget is refused before it is sent;
  - persisted blocks: every 429 stores "<family> blocked until <time>"; until then every process refuses that family
    (a short block, up to `max_wait` seconds, is waited out instead).

The caller does: guard.acquire(family) right before the request, guard.on_429(family, retry_after, reason) on a 429.
Refusals raise GuardRefused (Blocked / BudgetExhausted) without any network call.
"""
from __future__ import annotations

import re
import sqlite3
import time
import urllib.parse
from pathlib import Path

DAY = 86400.0
LONG_BLOCK = 600.0            # a Retry-After above this (or reason QUOTA_EXCEEDED) is a quota block, not a throttle
MISSING_RETRY_AFTER = 3600.0  # a 429 without Retry-After: assume the worst of the short cases

_ID = re.compile(r"^[0-9A-Za-z]{16,}$")


class GuardRefused(Exception):
    """No request was sent: the family is blocked or over budget."""

    def __init__(self, msg, family, until=None):
        super().__init__(msg)
        self.family = family
        self.until = until


class Blocked(GuardRefused):
    pass


class BudgetExhausted(GuardRefused):
    pass


def family(path: str) -> str:
    """Endpoint family of a Web API path or URL: "search", "me", "me/tracks", "me/playlists", "me/player",
    "playlists", "playlists/items", "users/playlists", ... (ids dropped)."""
    p = urllib.parse.urlsplit(path).path if "://" in path else path.split("?")[0]
    if "/v1/" in p:
        p = p.split("/v1/", 1)[1]
    parts = [x for x in p.strip("/").split("/") if x]
    if not parts:
        return "?"
    if parts[0] == "me":
        return "/".join(parts[:2])
    rest = [x for x in parts[1:] if not _ID.match(x)]
    return "/".join([parts[0]] + rest[:1])


def when(t: float | None) -> str:
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(t)) if t else "?"


class Guard:
    def __init__(self, path, *, window=30.0, per_window=20, min_gap=0.5, daily_total=600, daily_family=None,
                 max_wait=60.0, clock=time.time, sleep=time.sleep, label=""):
        self.path = Path(path)
        self.window, self.per_window, self.min_gap = float(window), int(per_window), float(min_gap)
        self.daily_total = int(daily_total) if daily_total else 0
        self.daily_family = dict(daily_family or {})
        self.max_wait = float(max_wait)
        self.clock, self.sleep, self.label = clock, sleep, label
        self.sent = 0          # requests this Guard object let through
        self.waited = 0.0      # seconds spent pacing

    # ------------------------------------------------------------------ storage
    def _con(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        c = sqlite3.connect(str(self.path), timeout=60, isolation_level=None)
        c.executescript("""
            CREATE TABLE IF NOT EXISTS calls (ts REAL NOT NULL, family TEXT NOT NULL, budgeted INTEGER NOT NULL,
                label TEXT);
            CREATE INDEX IF NOT EXISTS ix_calls_ts ON calls(ts);
            CREATE TABLE IF NOT EXISTS blocks (family TEXT PRIMARY KEY, until REAL NOT NULL, set_at REAL NOT NULL,
                retry_after REAL, reason TEXT, label TEXT);
        """)
        return c

    def blocks(self) -> dict:
        """Active blocks: family -> epoch until which it must not be called."""
        c = self._con()
        try:
            now = self.clock()
            return {f: u for f, u in c.execute("SELECT family, until FROM blocks WHERE until > ?", (now,))}
        finally:
            c.close()

    def _blocked_until(self, c, fam, now):
        r = c.execute("SELECT MAX(until) FROM blocks WHERE family IN (?, '*') AND until > ?", (fam, now)).fetchone()
        return r[0] or 0.0

    def family_limit(self, fam):
        return self.daily_family.get(fam, self.daily_family.get("*"))

    # ------------------------------------------------------------------ the gate
    def acquire(self, fam: str, *, budget: bool = True) -> float:
        """Reserve the earliest slot at which this request may be sent, record it, sleep until then -> slept
        seconds. Reservations are written in one transaction, so parallel processes get distinct slots and the
        window/gap hold across them. `budget=False` (the scrobble poller) is never refused for budget; blocks of
        its own family still apply. Raises Blocked / BudgetExhausted without sleeping."""
        c = self._con()
        try:
            c.execute("BEGIN IMMEDIATE")
            now = self.clock()
            until = self._blocked_until(c, fam, now)
            if until > now + self.max_wait:
                c.execute("COMMIT")
                raise Blocked(f"Spotify {fam}: blocked until {when(until)} after a 429 (no request sent)", fam, until)
            if budget:
                self._check_budget(c, fam, now)
            slot = self._slot(c, max(now, until))
            c.execute("INSERT INTO calls VALUES (?,?,?,?)", (slot, fam, 1 if budget else 0, self.label))
            c.execute("DELETE FROM calls WHERE ts < ?", (now - 2 * DAY,))
            c.execute("COMMIT")
        except BaseException:
            if c.in_transaction:
                c.execute("ROLLBACK")
            raise
        finally:
            c.close()
        self.sent += 1
        wait = slot - now
        if wait > 1e-6:
            self.waited += wait
            self.sleep(wait)
            return wait
        return 0.0

    def _slot(self, c, t):
        """Earliest time >= t that comes after every reserved call (first come, first served), keeps `min_gap`
        to the last one and leaves < per_window calls in the window (slot - window, slot]."""
        last = c.execute("SELECT MAX(ts) FROM calls").fetchone()[0]
        if last is not None:
            t = max(t, last + self.min_gap)
        ts = [r[0] for r in c.execute("SELECT ts FROM calls WHERE ts > ? ORDER BY ts", (t - self.window,))]
        if len(ts) >= self.per_window:
            t = max(t, ts[len(ts) - self.per_window] + self.window)
        return t

    def _check_budget(self, c, fam, now):
        since = now - DAY
        if self.daily_total:
            rows = [r[0] for r in c.execute("SELECT ts FROM calls WHERE budgeted = 1 AND ts > ? ORDER BY ts",
                                            (since,))]
            if len(rows) >= self.daily_total:
                free = rows[len(rows) - self.daily_total] + DAY
                c.execute("COMMIT")
                raise BudgetExhausted(f"Spotify daily budget used: {len(rows)}/{self.daily_total} requests in 24 h "
                                      f"(next free slot {when(free)}; no request sent)", fam, free)
        lim = self.family_limit(fam)
        if lim:
            rows = [r[0] for r in c.execute("SELECT ts FROM calls WHERE budgeted = 1 AND family = ? AND ts > ? "
                                            "ORDER BY ts", (fam, since))]
            if len(rows) >= lim:
                free = rows[len(rows) - lim] + DAY
                c.execute("COMMIT")
                raise BudgetExhausted(f"Spotify {fam} budget used: {len(rows)}/{lim} in 24 h "
                                      f"(next free slot {when(free)}; no request sent)", fam, free)

    def on_429(self, fam: str, retry_after, reason: str | None = None) -> tuple[float, bool]:
        """Store the block of `fam` for every process -> (until, is_long). A long block (quota) must stop the
        caller; a short one is waited out by the next acquire()."""
        try:
            ra = float(retry_after) if retry_after not in (None, "") else MISSING_RETRY_AFTER
        except (TypeError, ValueError):
            ra = MISSING_RETRY_AFTER
        ra = max(ra, 1.0)
        now = self.clock()
        until = now + ra
        is_long = ra > LONG_BLOCK or (reason or "").upper() == "QUOTA_EXCEEDED"
        c = self._con()
        try:
            c.execute("BEGIN IMMEDIATE")
            r = c.execute("SELECT until FROM blocks WHERE family = ?", (fam,)).fetchone()
            if not r or r[0] < until:
                c.execute("INSERT OR REPLACE INTO blocks VALUES (?,?,?,?,?,?)",
                          (fam, until, now, ra, reason, self.label))
            c.execute("COMMIT")
        finally:
            c.close()
        return until, is_long

    def block(self, fam: str, until: float, reason: str = "manual") -> None:
        """Record a block by hand (an observed 429 another tool got)."""
        c = self._con()
        try:
            c.execute("INSERT OR REPLACE INTO blocks VALUES (?,?,?,?,?,?)",
                      (fam, float(until), self.clock(), None, reason, self.label))
        finally:
            c.close()

    def usage(self) -> dict:
        """Requests in the last 30 s / 24 h (budgeted) per family, budgets and active blocks."""
        c = self._con()
        try:
            now = self.clock()
            by_fam = dict(c.execute("SELECT family, COUNT(*) FROM calls WHERE budgeted = 1 AND ts > ? GROUP BY family",
                                    (now - DAY,)))
            return {"last_window": c.execute("SELECT COUNT(*) FROM calls WHERE ts > ?",
                                             (now - self.window,)).fetchone()[0],
                    "last_24h": sum(by_fam.values()), "by_family_24h": by_fam,
                    "unbudgeted_24h": c.execute("SELECT COUNT(*) FROM calls WHERE budgeted = 0 AND ts > ?",
                                                (now - DAY,)).fetchone()[0],
                    "daily_total": self.daily_total, "daily_family": self.daily_family,
                    "blocks": {f: when(u) for f, u in c.execute("SELECT family, until FROM blocks WHERE until > ?",
                                                               (now,))}}
        finally:
            c.close()


def max_in_window(times, window=30.0) -> int:
    """Largest number of timestamps inside any window of `window` seconds (for tests and the simulation)."""
    ts = sorted(times)
    best, j = 0, 0
    for i, t in enumerate(ts):
        while ts[j] <= t - window:
            j += 1
        best = max(best, i - j + 1)
    return best
