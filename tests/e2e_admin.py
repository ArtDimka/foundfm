"""End-to-end check of the admin API against a throwaway instance (never the live one):
  start: FOUNDFM_DATA=<copy of data/foundfm.db + ids.db + edits.db + spotify.db> FOUNDFM_PORT=8791 FOUNDFM_NO_MB=1 FOUNDFM_NO_SPOTIFY=1 FOUNDFM_NO_EXT=1 FOUNDFM_NO_DISCOGS=1 FOUNDFM_NO_DEEZER=1 FOUNDFM_NO_DISCOVERY=1 python3 app/server.py
  run:   python3 -I -X utf8 tests/e2e_admin.py
FOUNDFM_NO_MB is mandatory: a second instance must never add another MusicBrainz caller (max 1 req/s).
FOUNDFM_NO_SPOTIFY keeps a copied Spotify login from polling (and rotating the live instance's tokens)."""
import json, sys, urllib.request, urllib.error
B = "http://127.0.0.1:8791"

def req(method, path, body=None, token=None, headers=None, raw=None, ctype=None):
    h = dict(headers or {})
    if token: h["X-Admin-Token"] = token
    data = raw
    if body is not None:
        data = json.dumps(body).encode(); h["Content-Type"] = "application/json"
    elif ctype: h["Content-Type"] = ctype
    r = urllib.request.Request(B + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=120) as x:
            b = x.read()
            return x.status, (json.loads(b) if x.headers.get_content_type() == "application/json" else b)
    except urllib.error.HTTPError as e:
        b = e.read()
        try: return e.code, json.loads(b)
        except Exception: return e.code, b

def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: ok.failed = True
ok.failed = False

s, t = req("GET", "/api/admin/token"); tok = t["token"]; ok(s == 200 and len(tok) == 32, "token via GET")
s, _ = req("GET", "/api/admin/token", headers={"Host": "evil.example:8791"}); ok(s == 403, f"foreign Host rejected ({s})")
s, _ = req("POST", "/api/admin/ops", body={"ops": []}); ok(s == 403, f"POST without token rejected ({s})")

S0 = req("GET", "/api/summary")[1]
print("start:", S0["total"], S0["artists"], S0["tracks"])

# --- duplicates + merge + undo
s, d = req("GET", "/api/admin/duplicates?kind=artist"); g = d["groups"][0]
print("first artist dup group:", g["why"], [(m["id"], m["name"], m["scrobbles"]) for m in g["members"]])
keep, drop = g["members"][0]["id"], g["members"][1]["id"]
s, r = req("POST", "/api/admin/ops", {"ops": [{"type": "merge", "kind": "artist", "from": drop, "into": keep}]}, tok)
ok(s == 200 and list(r["status"].values()) == ["applied"], f"merge artist applied ({s}, {r.get('status')}, {r.get('seconds')}s)")
S1 = req("GET", "/api/summary")[1]
ok(S1["artists"] == S0["artists"] - 1 and S1["total"] == S0["total"], "artist count -1, scrobbles unchanged")
ok(req("GET", f"/api/artist/{drop}")[0] == 404, "merged-away artist id gone")
op_id = r["ids"][0]
s, r = req("POST", "/api/admin/undo", {"id": op_id, "undone": True}, tok)
S2 = req("GET", "/api/summary")[1]
ok(S2["artists"] == S0["artists"] and req("GET", f"/api/artist/{drop}")[0] == 200, "undo restores artist with its old id")

# --- no-album queue + set_album
s, q = req("GET", "/api/admin/no-album?limit=3")
print("no-album:", q["total"], "tracks,", q["with_suggestion"], "with suggestion,", q["scrobbles"], "scrobbles")
withs = [i for i in req("GET", "/api/admin/no-album?only_suggested=1&limit=1")[1]["items"]]
it = withs[0]; print("sample:", it["track"], "-", it["artist"], "->", it["suggestion"])
s, r = req("POST", "/api/admin/ops", {"ops": [{"type": "set_album", "tracks": [it["track_id"]], "album_id": it["suggestion"]["album_id"], "scope": "missing"}]}, tok)
ok(s == 200 and list(r["status"].values()) == ["applied"], f"set_album applied ({r.get('status')})")
q2 = req("GET", f"/api/admin/no-album?artist_id={it['artist_id']}&q={urllib.request.quote(it['track'])}")[1]
ok(all(x["track_id"] != it["track_id"] for x in q2["items"]), "track left the no-album queue")
req("POST", "/api/admin/undo", {"id": r["ids"][0], "undone": True}, tok)

# --- apply suggestions (bulk) + undo
before = req("GET", "/api/admin/no-album?limit=1")[1]
s, r = req("POST", "/api/admin/ops", {"ops": [{"type": "apply_suggestions"}]}, tok)
after = req("GET", "/api/admin/no-album?limit=1")[1]
ok(s == 200 and after["total"] < before["total"], f"bulk suggestions: {before['total']} -> {after['total']} tracks without album ({r.get('seconds')}s)")
req("POST", "/api/admin/undo", {"id": r["ids"][0], "undone": True}, tok)
ok(req("GET", "/api/admin/no-album?limit=1")[1]["total"] == before["total"], "bulk undo restores the queue")

# --- rename
a = req("GET", "/api/top?type=artists&limit=1")[1]["items"][0]
s, r = req("POST", "/api/admin/ops", {"ops": [{"type": "rename", "kind": "artist", "id": a["id"], "name": a["name"] + " TEST"}]}, tok)
ok(req("GET", f"/api/artist/{a['id']}")[1]["name"].endswith(" TEST"), "rename visible")
req("POST", "/api/admin/undo", {"id": r["ids"][0], "undone": True}, tok)
ok(req("GET", f"/api/artist/{a['id']}")[1]["name"] == a["name"], "rename undone")

# --- hide one scrobble
latest = req("GET", "/api/scrobbles?limit=1")[1]["items"][0]
s, r = req("POST", "/api/admin/ops", {"ops": [{"type": "hide", "track_id": latest["track_id"], "ts": latest["ts"]}]}, tok)
ok(req("GET", "/api/summary")[1]["total"] == S0["total"] - 1, "hidden scrobble gone from total")
req("POST", "/api/admin/undo", {"id": r["ids"][0], "undone": True}, tok)
ok(req("GET", "/api/summary")[1]["total"] == S0["total"], "hide undone")

# --- validation errors
s, r = req("POST", "/api/admin/ops", {"ops": [{"type": "merge", "kind": "artist", "from": 1, "into": 1}]}, tok); ok(s == 400, f"self-merge rejected: {r}")
s, r = req("POST", "/api/admin/ops", {"ops": [{"type": "merge", "kind": "album", "from": 1, "into": 3}]}, tok)
print("album cross-artist merge ->", s, r)

# --- image upload / reset
png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 2000
al = req("GET", "/api/top?type=albums&limit=1")[1]["items"][0]
s, r = req("POST", f"/api/admin/image?kind=album&id={al['id']}", raw=png, token=tok, ctype="image/png"); ok(s == 200, f"image upload ({s} {r})")
s, b = req("GET", f"/img/album/{al['id']}"); ok(s == 200 and b == png, "custom image served")
s, r = req("POST", f"/api/admin/image?kind=album&id={al['id']}", raw=b"not an image", token=tok, ctype="image/png"); ok(s == 400, f"non-image rejected ({r})")
s, r = req("POST", "/api/admin/image-reset", {"kind": "album", "id": al["id"]}, tok); ok(s == 200, "image reset")
s, b = req("GET", f"/img/album/{al['id']}"); ok(b != png, "custom image gone after reset")

# --- Discogs link (the throwaway instance runs with FOUNDFM_NO_DISCOGS=1: refused, nothing sent)
s, r = req("POST", "/api/admin/discogs-link", {"kind": "album", "id": al["id"], "url": "https://www.discogs.com/master/1"})
ok(s == 403, f"discogs-link without token rejected ({s})")
s, r = req("POST", "/api/admin/discogs-link", {"kind": "album", "id": al["id"], "url": "https://www.discogs.com/master/1"}, tok)
ok(s == 400 and "off" in str(r), f"discogs-link refused while Discogs is off ({s} {r})")
s, r = req("GET", "/api/admin/mb-missing?kind=album")
ok(s == 200 and r["discogs"]["enabled"] is False, "mb-missing reports Discogs off")

h = req("GET", "/api/admin/history")[1]["items"]
print("history:", len(h), "ops;", [(x["id"], x["undone"], x["status"]) for x in h[:4]])
print("ALL OK" if not ok.failed else "SOME FAILED")
sys.exit(1 if ok.failed else 0)
