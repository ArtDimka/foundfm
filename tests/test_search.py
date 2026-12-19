"""Search folding: any-language case-insensitive, ё = е (SQLite's own lower()/LIKE only fold ASCII)."""
import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))
import db  # noqa: E402


class Fold(unittest.TestCase):
    def test_fold(self):
        self.assertEqual(db.fold("Грот"), "грот")
        self.assertEqual(db.fold("ЧЁРНАЯ Экономика"), "черная экономика")
        self.assertEqual(db.fold("Straße"), "strasse")
        self.assertEqual(db.fold(None), "")

    def test_sql_like_with_fold(self):
        c = sqlite3.connect(":memory:")
        c.create_function("fold", 1, db.fold, deterministic=True)
        c.executescript("CREATE TABLE a (name TEXT); INSERT INTO a VALUES ('Грот'), ('Лёд 9'), ('Numb');")
        q = lambda s: [r[0] for r in c.execute("SELECT name FROM a WHERE fold(name) LIKE ?", (f"%{db.fold(s)}%",))]
        self.assertEqual(q("грот"), ["Грот"])
        self.assertEqual(q("ГРОТ"), ["Грот"])
        self.assertEqual(q("лед"), ["Лёд 9"])
        self.assertEqual(q("NUMB"), ["Numb"])
        # the bug this fixes: plain SQLite does not fold Cyrillic
        self.assertEqual(c.execute("SELECT lower('Грот') LIKE 'грот'").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
