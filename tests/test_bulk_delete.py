"""Deleting whole tracks in bulk: the totals shown in the confirmation and one batch of hide ops.
Run: python3 -I -m unittest discover -s tests   (from FoundFM/)"""
import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import admin  # noqa: E402
import db  # noqa: E402
from test_ops import Base  # noqa: E402


class TestBulkDelete(Base):
    def setUp(self):
        super().setUp()
        self.build()
        self.c = sqlite3.connect(db.DB_PATH)
        self.c.row_factory = sqlite3.Row

    def tearDown(self):
        self.c.close()
        super().tearDown()

    def ids(self, *keys):
        return [self.c.execute("SELECT id FROM tracks WHERE key = ?", (k,)).fetchone()[0] for k in keys]

    def test_totals_count_every_scrobble_of_the_marked_tracks(self):
        t = admin.track_totals(self.c, {"ids": ",".join(map(str, self.ids("numb", "hero")))})
        self.assertEqual({i["name"]: i["n"] for i in t["items"]}, {"Numb": 2, "Hero": 1})
        self.assertEqual(t["scrobbles"], 3)
        self.assertEqual(t["items"][0]["name"], "Numb")   # biggest first

    def test_bad_input_is_refused(self):
        for q in ({}, {"ids": ""}, {"ids": "x,1"}, {"ids": ",".join(map(str, range(5001)))}):
            with self.assertRaises(admin.Bad):
                admin.track_totals(self.c, q)

    def test_one_batch_deletes_whole_tracks_and_nothing_else(self):
        ids = self.ids("numb", "monster")
        ops = admin.to_ops(self.c, [{"type": "hide", "track_id": i} for i in ids])
        self.assertEqual([o[0] for o in ops], ["hide", "hide"])
        self.assertTrue(all(o[1]["ts"] is None for o in ops))
        self.build([{"id": n, "type": t, "payload": p} for n, (t, p, _) in enumerate(ops, 1)])
        left = {r[0] for r in self.q("SELECT t.key FROM scrobbles s JOIN tracks t ON t.id = s.track_id")}
        self.assertNotIn("numb", left)
        self.assertNotIn("monster", left)
        self.assertEqual(self.q("SELECT COUNT(*) FROM scrobbles")[0][0], 7 - 2 - 1)


if __name__ == "__main__":
    unittest.main()
