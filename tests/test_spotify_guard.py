"""Spotify request guard (app/spotify_guard.py) as the playlist builder and the poller use it: no bursts above the
window, a daily budget, a long 429 remembered across restarts and by a second process, the poller going on while
search is blocked, and builds that reuse the match cache. Every HTTP call is faked.
Run: python3 -I -m unittest discover -s tests   (from FoundFM/)"""
import json
import os
import random
import sqlite3
import subprocess
import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))
import db  # noqa: E402
import playlists as pl  # noqa: E402
import spotify  # noqa: E402
import spotify_guard  # noqa: E402
from test_playlists import HIST, Base  # noqa: E402

APP = str(Path(__file__).resolve().parent.parent / "app")
LONG = (429, {"Retry-After": "71259"}, b'{"error":{"status":429,"message":"API rate limit exceeded"}}')


def searches(sp):
    return [u for m, u, *_ in sp.calls if "/v1/search" in u]


class GuardBase(Base):
    ROWS = HIST

    def setUp(self):
        super().setUp()
        self.saved_limits = (spotify.DAILY_TOTAL, dict(spotify.DAILY_FAMILY), pl.MAX_SEARCHES)
        self.connect()
        for artist, title in (("Old Band", "Golden Song"), ("Old Band", "Second Song"), ("Old Band", "Third Song"),
                              ("Split Band", "Tune"), ("Few Band", "Rare")):
            self.sp.track(artist, title)

    def tearDown(self):
        spotify.DAILY_TOTAL, spotify.DAILY_FAMILY, pl.MAX_SEARCHES = self.saved_limits
        super().tearDown()

    def guard_rows(self):
        c = sqlite3.connect(db.DATA / spotify.GUARD_FILE)
        try:
            return c.execute("SELECT ts, family FROM calls ORDER BY ts").fetchall()
        finally:
            c.close()


class TestPacing(GuardBase):
    def test_no_burst_above_the_window(self):
        for i in range(70):
            spotify.api_call("GET", "/search", {"q": f"q{i}", "type": "track", "limit": 10})
        ts = [t for t, _ in self.guard_rows()]
        self.assertEqual(len(ts), 70)
        self.assertLessEqual(spotify_guard.max_in_window(ts, spotify.WINDOW), spotify.PER_WINDOW)
        # 70 requests at <= 20 per 30 s need at least 3 full windows of waiting
        self.assertGreaterEqual(sum(s for s in self.sleeps if s > spotify.CALL_GAP), 3 * spotify.WINDOW - 1)

    def test_daily_budget_refuses_without_a_request(self):
        spotify.DAILY_FAMILY = {"search": 3}
        for i in range(3):
            spotify.api_call("GET", "/search", {"q": f"b{i}", "type": "track"})
        n = len(self.sp.calls)
        with self.assertRaises(spotify.BudgetExhausted) as e:
            spotify.api_call("GET", "/search", {"q": "b3", "type": "track"})
        self.assertEqual(len(self.sp.calls), n)
        self.assertIn("budget", str(e.exception))
        self.assertIsInstance(e.exception, spotify.RateLimited)     # builds treat it like a pause
        spotify.api_call("GET", "/me")                               # other families unaffected
        self.assertEqual(len(self.sp.calls), n + 1)


class TestPersistedBlock(GuardBase):
    def test_long_429_blocks_the_family_across_restart_and_processes(self):
        self.sp.forced = [LONG]
        with self.assertRaises(spotify.RateLimited) as e:
            spotify.api_call("GET", "/search", {"q": "x", "type": "track"})
        self.assertEqual(e.exception.retry_after, 71259)
        self.assertEqual(len(searches(self.sp)), 1)
        # "restart": the in-memory state of the old code is gone, the guard file is not
        spotify._blocked_until[0], spotify._call_last[0] = 0.0, 0.0
        for q in ("y", "z"):
            with self.assertRaises(spotify.RateLimited) as e:
                spotify.api_call("GET", "/search", {"q": q, "type": "track"})
            self.assertGreater(e.exception.retry_after, 71000)
        self.assertEqual(len(searches(self.sp)), 1)
        self.assertIn("search", spotify.guard_status()["blocks"])
        # a second process on the same data folder: refused before any HTTP call
        child = db.DATA / "child.py"
        child.write_text(
            "import json, sys\n"
            f"sys.path.insert(0, {APP!r})\n"
            "import db, spotify\n"
            "from pathlib import Path\n"
            "db.DATA = Path(sys.argv[1]); db.SPOTIFY_DB = db.DATA / 'spotify.db'\n"
            "calls = []\n"
            "spotify._http = lambda *a, **k: calls.append(a) or (200, {}, b'{\"items\": []}')\n"
            "res = []\n"
            "for path in ('/search', '/me/player/recently-played'):\n"
            "    try:\n"
            "        spotify.api_call('GET', path, {'q': 'x', 'type': 'track'}); res.append('sent')\n"
            "    except spotify.RateLimited:\n"
            "        res.append('refused')\n"
            "print(json.dumps({'http': [a[1].split('?')[0] for a in calls], 'res': res}))\n", encoding="utf-8")
        env = {k: v for k, v in os.environ.items() if k != "FOUNDFM_NO_SPOTIFY"}
        out = subprocess.run([sys.executable, "-I", str(child), str(db.DATA)], capture_output=True, text=True,
                             env=env, timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr[-800:])
        got = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(got["res"], ["refused", "sent"])
        self.assertEqual(got["http"], ["https://api.spotify.com/v1/me/player/recently-played"])

    def test_poller_keeps_scrobbling_while_search_is_blocked(self):
        self.sp.forced = [LONG]
        with self.assertRaises(spotify.RateLimited):
            spotify.api_call("GET", "/search", {"q": "x", "type": "track"})
        from test_spotify import item   # noqa: E402  (same fake play shape the poller tests use)
        self.sp.recent = [item(int(time.time()) - 600, "A", "One")]
        self.assertEqual(spotify.tick(), spotify.POLL_SECONDS)
        self.assertIsNone(spotify.status()["last_error"])
        self.assertTrue(any("/me/player/recently-played" in u for m, u, *_ in self.sp.calls))

    def test_build_after_block_sends_no_search_and_still_uses_the_cache(self):
        p1 = pl.build("nostalgia", rng=random.Random(1))
        self.assertTrue(p1["tracks"])
        guard = spotify.guard()
        guard.block("search", time.time() + 70000, reason="test")
        self.sp.calls.clear()
        c = pl._db()
        c.execute("DELETE FROM sp_match WHERE uri IS NULL")         # misses must be asked again ...
        c.commit()
        c.close()
        p2 = pl.build("nostalgia", rng=random.Random(1))
        self.assertEqual(searches(self.sp), [])                      # ... but search is blocked: none sent
        self.assertEqual(sorted(t["uri"] for t in p2["tracks"]), sorted(t["uri"] for t in p1["tracks"]))


class TestCache(GuardBase):
    def test_repeat_build_makes_zero_search_calls(self):
        p1 = pl.build("nostalgia", rng=random.Random(1))
        n1 = len(searches(self.sp))
        self.assertGreater(n1, 0)
        self.assertEqual(p1["stats"]["spotify_searches"], n1)
        self.sp.calls.clear()
        p2 = pl.build("nostalgia", rng=random.Random(1))
        self.assertEqual(searches(self.sp), [])
        self.assertEqual(p2["stats"]["spotify_searches"], 0)
        self.assertEqual([t["uri"] for t in p2["tracks"]], [t["uri"] for t in p1["tracks"]])

    def test_found_tracks_stay_cached_longer_than_misses(self):
        c = pl._db()
        try:
            hit = pl.find_track(c, "Old Band", "Golden Song")
            self.assertIsNotNone(hit)
            self.assertIsNone(pl.find_track(c, "Nobody", "Nothing"))
            old = int(time.time()) - 60 * DAY_S
            c.execute("UPDATE sp_match SET fetched_at = ?", (old,))
            c.commit()
            self.assertEqual(pl.cached_match(c, "Old Band", "Golden Song"), (True, hit))   # hit: 365 days
            self.assertEqual(pl.cached_match(c, "Nobody", "Nothing"), (False, None))       # miss: 30 days
        finally:
            c.close()

    def test_search_cap_per_build(self):
        pl.MAX_SEARCHES = 2
        p = pl.build("nostalgia", rng=random.Random(1))
        self.assertEqual(len(searches(self.sp)), 2)
        self.assertTrue(any("limit of 2 Spotify searches" in n for n in p["notes"]), p["notes"])


DAY_S = 86400

if __name__ == "__main__":
    unittest.main()
