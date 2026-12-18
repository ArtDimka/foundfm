"""FoundFM: build the SQLite library from a Last.fm CSV export, replaying the edit log on top.

The CSV is never touched. Edits live in data/edits.db as a log of operations that reference entities by
stable *keys* (normalised names), not row ids. `build()` loads the CSV, replays the active operations in
order, then writes foundfm.db. Entity ids come from a persistent map (data/ids.db), so everything keyed by
id elsewhere (MusicBrainz data, cached images) survives a rebuild, a merge and an undo.
"""
import csv
import os
import sqlite3
import sys
import time
from pathlib import Path

import config

ROOT, DATA = config.ROOT, config.DATA
DB_PATH = DATA / "foundfm.db"
IDS_DB = DATA / "ids.db"
MB_DB = DATA / "mb.db"
DEFAULT_CSV = config.csv_path()
SEP = "\x1f"

SCHEMA = """
CREATE TABLE artists (id INTEGER PRIMARY KEY, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE, mbid TEXT);
CREATE TABLE albums  (id INTEGER PRIMARY KEY, artist_id INTEGER NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL, mbid TEXT,
                      UNIQUE(artist_id, key));
CREATE TABLE tracks  (id INTEGER PRIMARY KEY, artist_id INTEGER NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL, mbid TEXT,
                      UNIQUE(artist_id, key));
CREATE TABLE scrobbles (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, artist_id INTEGER NOT NULL,
                        album_id INTEGER, track_id INTEGER NOT NULL);
CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
CREATE INDEX ix_s_ts ON scrobbles(ts);
CREATE INDEX ix_s_artist ON scrobbles(artist_id, ts);
CREATE INDEX ix_s_album ON scrobbles(album_id, ts);
CREATE INDEX ix_s_track ON scrobbles(track_id, ts);
"""


def norm(s: str) -> str:
    return " ".join((s or "").split()).casefold()


def connect():
    """Read-only connection to the library, with the MusicBrainz database attached as `mb`."""
    c = sqlite3.connect(f"file:{DB_PATH.as_posix()}?mode=ro", uri=True)
    c.row_factory = sqlite3.Row
    c.execute(f"ATTACH DATABASE 'file:{MB_DB.as_posix()}?mode=ro' AS mb")
    return c


# ---------------------------------------------------------------- in-memory library
class Lib:
    """rows: [ts, artist_key, album_key|None, track_key] (mutable lists).
    artists: ak -> [name, mbid]; albums: (ak, alk) -> [name, mbid]; tracks: (ak, tk) -> [name, mbid]."""

    def __init__(self):
        self.rows, self.artists, self.albums, self.tracks = [], {}, {}, {}
        self.skipped = 0


def load_csv(csv_path: Path) -> Lib:
    lib = Lib()
    with open(csv_path, encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            try:
                ts = int(r["uts"])
            except (KeyError, ValueError):
                lib.skipped += 1
                continue
            artist = " ".join((r.get("artist") or "").split())
            track = " ".join((r.get("track") or "").split())
            album = " ".join((r.get("album") or "").split())
            if not artist or not track:
                lib.skipped += 1
                continue
            ak, tk = norm(artist), norm(track)
            a = lib.artists.get(ak)
            if a is None:
                lib.artists[ak] = [artist, r.get("artist_mbid") or None]
            elif not a[1] and r.get("artist_mbid"):
                a[1] = r["artist_mbid"]
            if (ak, tk) not in lib.tracks:
                lib.tracks[(ak, tk)] = [track, r.get("track_mbid") or None]
            alk = None
            if album:
                alk = norm(album)
                al = lib.albums.get((ak, alk))
                if al is None:
                    lib.albums[(ak, alk)] = [album, r.get("album_mbid") or None]
                elif not al[1] and r.get("album_mbid"):
                    al[1] = r["album_mbid"]
            lib.rows.append([ts, ak, alk, tk])
    return lib


# ---------------------------------------------------------------- operations
def _fill(dst, src):
    if dst is not None and src is not None and not dst[1] and src[1]:
        dst[1] = src[1]


def _merge_artist(lib, idx, p):
    f, i = p["from"], p["into"]
    if f == i or f not in lib.artists or i not in lib.artists:
        return "skipped: artist not found"
    for (ak, tk) in [k for k in lib.tracks if k[0] == f]:
        src, dst = lib.tracks.pop((ak, tk)), lib.tracks.get((i, tk))
        if dst is None:
            lib.tracks[(i, tk)] = src
        else:
            _fill(dst, src)
        moved = idx.pop((f, tk), [])
        for r in moved:
            r[1] = i
        idx.setdefault((i, tk), []).extend(moved)
    for (ak, alk) in [k for k in lib.albums if k[0] == f]:
        src, dst = lib.albums.pop((ak, alk)), lib.albums.get((i, alk))
        if dst is None:
            lib.albums[(i, alk)] = src
        else:
            _fill(dst, src)
    _fill(lib.artists[i], lib.artists[f])
    del lib.artists[f]
    return None


def _merge_album(lib, idx, p):
    a, f, i = p["a"], p["from"], p["into"]
    if f == i or (a, f) not in lib.albums or (a, i) not in lib.albums:
        return "skipped: album not found"
    for r in lib.rows:
        if r[1] == a and r[2] == f:
            r[2] = i
    _fill(lib.albums[(a, i)], lib.albums[(a, f)])
    del lib.albums[(a, f)]
    return None


def _merge_track(lib, idx, p):
    a, f, i = p["a"], p["from"], p["into"]
    if f == i or (a, f) not in lib.tracks or (a, i) not in lib.tracks:
        return "skipped: track not found"
    moved = idx.pop((a, f), [])
    for r in moved:
        r[3] = i
    idx.setdefault((a, i), []).extend(moved)
    _fill(lib.tracks[(a, i)], lib.tracks[(a, f)])
    del lib.tracks[(a, f)]
    return None


def _rename(lib, idx, p):
    name = " ".join((p.get("name") or "").split())
    key = {"artist": p.get("a"), "album": (p.get("a"), p.get("k")), "track": (p.get("a"), p.get("k"))}.get(p.get("kind"))
    table = {"artist": lib.artists, "album": lib.albums, "track": lib.tracks}.get(p.get("kind"))
    if not name or table is None or key not in table:
        return "skipped: not found"
    table[key][0] = name
    return None


def _set_album(lib, idx, p):
    done = missing = 0
    for it in p["items"]:
        a, t, al = it["a"], it["t"], it.get("al")
        rows = idx.get((a, t))
        if not rows or (a, t) not in lib.tracks:
            missing += 1
            continue
        if al is not None and (a, al) not in lib.albums:
            lib.albums[(a, al)] = [it.get("al_name") or al, None]
        for r in rows:
            if p.get("scope") == "all" or r[2] is None:
                r[2] = al
        done += 1
    if not done:
        return "skipped: tracks not found"
    return None if not missing else f"applied ({done} tracks, {missing} not found)"


def _hide(lib, idx, p):
    a, t, ts = p["a"], p["t"], p.get("ts")
    rows = idx.get((a, t))
    if not rows:
        return "skipped: track not found"
    gone = [r for r in rows if ts is None or r[0] == ts]
    if not gone:
        return "skipped: scrobble not found"
    ids = {id(r) for r in gone}
    lib.rows = [r for r in lib.rows if id(r) not in ids]
    idx[(a, t)] = [r for r in rows if id(r) not in ids]
    return None


HANDLERS = {"merge_artist": _merge_artist, "merge_album": _merge_album, "merge_track": _merge_track,
            "rename": _rename, "set_album": _set_album, "hide": _hide}


def apply_ops(lib: Lib, ops: list) -> dict:
    """ops: [{'id', 'type', 'payload'}] in order. -> {op id: status text}."""
    idx = {}
    for r in lib.rows:
        idx.setdefault((r[1], r[3]), []).append(r)
    status = {}
    for op in ops:
        h = HANDLERS.get(op["type"])
        try:
            res = h(lib, idx, op["payload"]) if h else "skipped: unknown operation"
        except Exception as e:  # a broken op must never stop the library from building
            res = f"skipped: {type(e).__name__}: {e}"
        status[op["id"]] = res or "applied"
    # drop entities nobody scrobbled any more
    used_t = {(r[1], r[3]) for r in lib.rows}
    used_a = {(r[1], r[2]) for r in lib.rows if r[2] is not None}
    used_ar = {r[1] for r in lib.rows}
    lib.tracks = {k: v for k, v in lib.tracks.items() if k in used_t}
    lib.albums = {k: v for k, v in lib.albums.items() if k in used_a}
    lib.artists = {k: v for k, v in lib.artists.items() if k in used_ar}
    return status


# ---------------------------------------------------------------- stable ids
def _tkey(kind, key):
    return key if kind == "artist" else SEP.join(key)


class IdMap:
    """Persistent (kind, key) -> id. Ids are never reused, so merges and undo keep every other id valid."""

    def __init__(self):
        DATA.mkdir(parents=True, exist_ok=True)
        fresh = not IDS_DB.exists()
        self.c = sqlite3.connect(IDS_DB)
        self.c.execute("CREATE TABLE IF NOT EXISTS ids (kind TEXT NOT NULL, k TEXT NOT NULL, id INTEGER NOT NULL, "
                       "PRIMARY KEY (kind, k))")
        self.map = {"artist": {}, "album": {}, "track": {}}
        for kind, k, i in self.c.execute("SELECT kind, k, id FROM ids"):
            self.map[kind][k] = i
        if fresh and DB_PATH.exists():
            self._seed_from_db()
        self.next = {kind: max(self.map[kind].values(), default=0) + 1 for kind in self.map}
        self.new = []

    def _seed_from_db(self):
        """First run after the id map was introduced: keep the ids the current library already uses."""
        old = sqlite3.connect(f"file:{DB_PATH.as_posix()}?mode=ro", uri=True)
        akey = {}
        for i, k in old.execute("SELECT id, key FROM artists"):
            self.map["artist"][k] = i
            akey[i] = k
        for i, ar, k in old.execute("SELECT id, artist_id, key FROM albums"):
            self.map["album"][_tkey("album", (akey[ar], k))] = i
        for i, ar, k in old.execute("SELECT id, artist_id, key FROM tracks"):
            self.map["track"][_tkey("track", (akey[ar], k))] = i
        old.close()
        for kind, m in self.map.items():
            self.c.executemany("INSERT OR IGNORE INTO ids VALUES (?,?,?)", [(kind, k, i) for k, i in m.items()])
        self.c.commit()

    def get(self, kind, key):
        k = _tkey(kind, key)
        i = self.map[kind].get(k)
        if i is None:
            i = self.next[kind]
            self.next[kind] += 1
            self.map[kind][k] = i
            self.new.append((kind, k, i))
        return i

    def save(self):
        self.c.executemany("INSERT OR IGNORE INTO ids VALUES (?,?,?)", self.new)
        self.c.commit()
        self.c.close()


# ---------------------------------------------------------------- build
def _swap_in(tmp: Path, db_path: Path):
    """Replace the live library's content in ONE transaction. (Replacing the file fails on Windows while any
    reader has it open; this way readers keep working and see old data until the commit, new data after it.)"""
    if not db_path.exists():
        os.replace(tmp, db_path)
        return
    c = sqlite3.connect(db_path, timeout=60)
    c.execute("ATTACH DATABASE ? AS new", (str(tmp),))
    with c:
        for t in ("scrobbles", "tracks", "albums", "artists", "meta"):
            c.execute(f"DELETE FROM main.{t}")
        for t in ("artists", "albums", "tracks", "scrobbles", "meta"):
            c.execute(f"INSERT INTO main.{t} SELECT * FROM new.{t}")
    c.execute("DETACH DATABASE new")
    c.close()
    tmp.unlink()  # our own scratch build


def build(csv_path: Path = DEFAULT_CSV, db_path: Path = DB_PATH, ops: list = None) -> dict:
    DATA.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    lib = load_csv(csv_path)
    status = apply_ops(lib, ops or [])
    ids = IdMap()

    tmp = db_path.with_suffix(".building")
    if tmp.exists():
        tmp.unlink()
    con = sqlite3.connect(tmp)
    con.executescript(SCHEMA)
    a_rows, al_rows, t_rows = [], [], []
    for ak, (name, mbid) in lib.artists.items():
        a_rows.append((ids.get("artist", ak), name, ak, mbid))
    for (ak, alk), (name, mbid) in lib.albums.items():
        al_rows.append((ids.get("album", (ak, alk)), ids.get("artist", ak), name, alk, mbid))
    for (ak, tk), (name, mbid) in lib.tracks.items():
        t_rows.append((ids.get("track", (ak, tk)), ids.get("artist", ak), name, tk, mbid))
    s_rows = [(r[0], ids.get("artist", r[1]), ids.get("album", (r[1], r[2])) if r[2] is not None else None,
               ids.get("track", (r[1], r[3]))) for r in sorted(lib.rows, key=lambda r: r[0])]
    con.executemany("INSERT INTO artists(id,name,key,mbid) VALUES (?,?,?,?)", a_rows)
    con.executemany("INSERT INTO albums(id,artist_id,name,key,mbid) VALUES (?,?,?,?,?)", al_rows)
    con.executemany("INSERT INTO tracks(id,artist_id,name,key,mbid) VALUES (?,?,?,?,?)", t_rows)
    con.executemany("INSERT INTO scrobbles(ts,artist_id,album_id,track_id) VALUES (?,?,?,?)", s_rows)
    con.executemany("INSERT INTO meta VALUES (?,?)", [
        ("source", csv_path.name), ("imported_at", str(int(time.time()))), ("skipped", str(lib.skipped)),
        ("ops_applied", str(sum(1 for v in status.values() if v.startswith("applied")))),
    ])
    con.commit()
    con.close()
    ids.save()
    _swap_in(tmp, db_path)
    return {"scrobbles": len(s_rows), "artists": len(a_rows), "albums": len(al_rows), "tracks": len(t_rows),
            "skipped": lib.skipped, "seconds": round(time.time() - t0, 1), "op_status": status}


if __name__ == "__main__":
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_CSV
    res = build(src)
    res.pop("op_status")
    print(res)
