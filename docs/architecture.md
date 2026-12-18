# Architecture

FoundFM is a read-mostly web app over one SQLite library that is **derived data**: it can always be rebuilt from
the CSV export plus the edit log.

```
recenttracks-<user>.csv ──┐
                          ├─► db.build() ─► data/foundfm.db ─► read API ─► static web app
data/edits.db (edit log) ─┘        ▲
data/ids.db (stable ids) ──────────┘
data/mb.db (MusicBrainz answers) ──► attached read-only as `mb`
data/img/ (artwork cache, custom images)
```

## Build (`app/db.py`)

1. `load_csv` reads the export into memory: rows `[ts, artist_key, album_key|None, track_key]` and the entity
   tables. A *key* is the name with whitespace collapsed and case folded.
2. `apply_ops` replays the **active** edit-log operations in order (see below). A broken or stale operation is
   skipped with a reason, never fatal.
3. Entities nobody scrobbles any more are pruned, ids are assigned from `ids.db`, and the result is written to a
   scratch database.
4. `_swap_in` copies the scratch content into the live `foundfm.db` in a single transaction. Readers keep working
   and switch to the new data at commit. (Replacing the file would fail on Windows while a request has it open.)

## Edit log (`app/edits.py`, `app/admin.py`)

Operations reference entities by **key**, not by id, so they stay valid when the CSV is replaced by a newer export.

| type | payload |
| --- | --- |
| `merge_artist` | `from`, `into` (artist keys); tracks and albums with the same key are merged too |
| `merge_album` | `a`, `from`, `into` |
| `merge_track` | `a`, `from`, `into` |
| `rename` | `kind`, `a`, `k`, `name`: display name only, the key stays |
| `set_album` | `items: [{a, t, al, al_name}]`, `scope: missing | all`; creates the album if needed, `al: null` clears |
| `hide` | `a`, `t`, `ts|null`: drop one scrobble or all scrobbles of a track |

The UI speaks ids; `admin.to_ops` translates them to keys and writes a human label. An op is never deleted:
**undo** sets `undone = 1` and rebuilds, **redo** clears it. Each rebuild stores every op's outcome
(`applied`, `skipped: …`).

## Stable ids (`data/ids.db`)

`(kind, key) → id`, assigned once and never reused. Because of this, anything keyed by id (MusicBrainz data, image
cache, custom images) survives rebuilds, merges and undo. A merged-away entity keeps its id and gets it back on undo.
Do not delete `ids.db` unless you also discard `mb.db` and `data/img/`.

## Read API (`app/server.py`)

`/api/summary`, `/api/period`, `/api/top`, `/api/scrobbles`, `/api/timeline`, `/api/heatmap`, `/api/dist`,
`/api/years`, `/api/search`, `/api/genres`, `/api/mb`, `/api/artist|album|track/<id>`, `/img/<kind>/<id>`.
Period filters are `from` / `to` Unix timestamps. Per-day and per-hour statistics use the configured fixed offset.

Images answer `200` (cached), `202` (queued, the client retries) or `404` (nothing found). The client loads them
through a small pool instead of `<img>` tags so slow lookups never block API calls (browsers cap connections per
host).

## Admin API (`/api/admin/*`)

Reads are checked against the `Host` header (DNS-rebinding guard). Writes also need the `X-Admin-Token` header; the
token lives in `data/admin.token` and is served to same-origin JavaScript by `GET /api/admin/token`.

`POST ops`, `undo`, `dismiss`, `image`, `image-reset`; `GET no-album`, `duplicates`, `mb-missing`, `pick`, `history`.

Clean-up queues:

- **no-album**: per track, scrobbles with and without album; the suggestion is the track's most common album from
  its other scrobbles, else a MusicBrainz tracklist of one of the artist's albums that contains the title.
- **duplicates**: names are compared with letters and digits only (so spaces, case and punctuation vanish; tracks also
  drop "feat. …"); groups of identical normalised names, plus pairs with a similarity of at least 0.9 inside an
  artist (or inside a three-letter bucket for artists). Dismissed groups are remembered.

## MusicBrainz worker (`app/mb.py`)

One daemon thread, jobs ordered by play count across artists, releases and recordings. Every HTTP call goes
through `_get`: at least 1.1 s between request starts, 429 and 503 answers wait 60 s and 5 s, and
`/api/mb` reports `max_requests_in_1s` as evidence (it must stay 1).

Lookup is by the Last.fm MBID when the export has one, otherwise a search with a strict score and exact
normalised-title check, then a lookup with sub-resources (`aliases`, `tags`, `genres`, `url-rels`, `recordings`,
`labels`, `release-groups`, `isrcs`, `work-rels`, `artist-rels` where valid for the entity). The full answer is stored
zlib-compressed in `mb_raw`; derived tables are `mb_genre` (for genre stats) and `track_len` (track lengths, also
filled from release tracklists). Anything not found is stored as `none` so it is not asked again.

Never add a second caller (for example another server instance, or tests, against musicbrainz.org): the limit
is per client. A throwaway test instance must set `FOUNDFM_NO_MB=1`.

## Frontend (`app/static`)

Plain JavaScript, hash routing, no framework or build. `app.js` renders the pages and exposes `window.FFM`;
`admin.js` adds edit mode and the Clean-up and History pages through two hooks (`FFM_PAGES`, `FFM_ADMIN`). Charts are
hand-written SVG. Nothing is loaded from a CDN.
