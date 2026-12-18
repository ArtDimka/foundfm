# FoundFM

A private, local viewer **and editor** for your Last.fm scrobble history.

Last.fm still stores everything you ever listened to, but since December 2026 getting it back out through the
API needs a Pro subscription. FoundFM takes a CSV export of your history and turns it into a fast,
Last.fm-style web app that runs on your own machine: charts, top lists, calendar heatmap, artist / album /
track pages, MusicBrainz details and artwork. It also lets you **fix the history**: merge duplicate
artists, give orphan tracks an album, rename, delete a scrobble, swap an image. Every change is undoable and your
original CSV is never modified.

- Zero dependencies: Python standard library, SQLite, plain JavaScript. No build step, no Docker.
- Everything stays on your machine. The server listens on `127.0.0.1` only.
- Built for one person's library (61k scrobbles load and rebuild in about two seconds).

## Quick start

You need Python 3.10 or newer (developed and tested on 3.14; there is nothing to install).

1. **Get your data** as CSV, see [Getting your scrobbles](#getting-your-scrobbles).
2. Put the file in the project folder, named like `recenttracks-<yourname>.csv`.
3. Start the server:

   ```bash
   python app/server.py
   ```

4. Open <http://127.0.0.1:8790>.

The first start builds the library from the CSV into `data/` (a couple of seconds). After that, restarts are
instant. Optional settings are in [Configuration](#configuration).

## Getting your scrobbles

Last.fm has no official export button. Free options as of December 2026:

- **<https://lastfm.ghan.nl/export/>**: a third-party exporter. Enter your username, keep *Scrobbles* and
  *CSV*, press *Export*, wait for the progress counter to finish, save the file. It works as long as its author's
  API key stays valid, so export early and keep the file.
- Your own script against `user.getRecentTracks`: needs an API key, and since 2026-12-01 a key needs Last.fm Pro.

The CSV columns must be `uts,utc_time,artist,artist_mbid,album,album_mbid,track,track_mbid`. Some browsers leave
the download named `*.csv.crdownload`; the content is complete, just rename it to `.csv`. Roughly 2% of rows
share a timestamp with another row; that is normal, FoundFM keeps them all.

An AI agent doing this for you should follow [AGENTS.md](AGENTS.md).

## What you get

| Page | What it shows |
| --- | --- |
| Overview | Totals, scrobbles over time, top artists / tracks / albums for a period (7D to All, or a year), latest scrobbles, time listened |
| Scrobbles | Full history, search by track, artist or album, filter by artist / album / track |
| Artists, Albums, Tracks | Ranked lists with bars, filter, paging |
| Artist, Album, Track | Rank, first / last scrobble, history chart, top tracks, albums, **About** block from MusicBrainz (genres, country, label, release date, links, tracklist, credits) |
| Stats | Calendar heatmap per year, hour-of-day and weekday charts, top genres, year-by-year table, best day, longest streak |

Periods like 7D or 12M are counted back from your **last scrobble**, not from today, so an old export still
shows something. Times use the timezone you configure.

## Edit mode

Press **✎ Edit** in the header. Edit buttons appear on artist, album and track pages, a delete cross on every
scrobble row, and two extra pages:

- **Clean-up**
  - *Tracks without album*: tracks that have scrobbles with no album. Suggestions come from the same track's other
    scrobbles or from a MusicBrainz tracklist; apply one, apply all, or choose an album by hand.
  - *Possible duplicates*: artists, albums and tracks that differ only by spaces, case, punctuation or "feat.", plus
    very similar names. Nothing is merged without your click; "Not duplicates" hides a group.
  - *No MusicBrainz match*: the names MusicBrainz could not find, which are usually typos.
- **History**: every edit with **Undo** / **Redo**.

Operations: merge (artist, album, track), rename, set / clear album, delete scrobble(s), change or reset an
artist / album image (upload, drag and drop, or a link).

Your CSV stays untouched. Edits are a log (`data/edits.db`) replayed on top of the CSV at every rebuild, so they
survive a re-export: export again later, replace the CSV, rebuild, and your fixes apply to the new data.
See [docs/architecture.md](docs/architecture.md).

## MusicBrainz details

FoundFM can fetch everything MusicBrainz knows about your artists, releases and recordings: genres, tags,
country, formation date, labels, ISRCs, track lengths, credits, links. It runs in the background, most-played
items first, and is resumable.

- It sends **at most one request per second** (hard-coded 1.1 s gap, a single worker, back-off when the server is
  busy). MusicBrainz is a volunteer-run service; please keep it that way.
- MusicBrainz asks every client to identify itself, so you must set `contact` (your e-mail or a URL) in the
  configuration. Without it the lookups stay off and the rest of the app works normally.
- A full library takes days (about 40k lookups for 60k scrobbles, and the server is often busy). The interface
  fills in as results arrive; the footer shows progress.
- *Time listened* is the sum of the known track lengths, extrapolated for tracks not looked up yet, and labelled
  as an estimate.
- Raw answers are stored compressed in `data/mb.db`.

## Artwork

Artist pictures come from Deezer. Album covers come from the Cover Art Archive by exact MusicBrainz id when one is
known, otherwise from Deezer. Images are fetched lazily, cached in `data/img/`, and anything not found shows a
coloured placeholder. Custom images you set in edit mode win over both.

## Configuration

Optional. Put a `data/config.json`, or use environment variables (variables win):

```json
{
  "timezone": "Europe/Berlin",
  "timezone_offset_hours": 1,
  "contact": "you@example.com",
  "username": "yourname",
  "csv": "C:/path/to/recenttracks-yourname.csv",
  "port": 8790
}
```

| Setting | Variable | Default |
| --- | --- | --- |
| `timezone` (IANA name, used by the browser) | `FOUNDFM_TZ` | `UTC` |
| `timezone_offset_hours` (fixed offset for per-day and per-hour statistics) | `FOUNDFM_TZ_OFFSET_HOURS` | `0` |
| `contact` (MusicBrainz User-Agent) | `FOUNDFM_CONTACT` | none, lookups off |
| `username` | `FOUNDFM_USERNAME` | from the CSV file name |
| `csv` | `FOUNDFM_CSV` | newest `recenttracks-*.csv` in the project folder |
| `port` | `FOUNDFM_PORT` | `8790` |
| data folder | `FOUNDFM_DATA` | `./data` |

The offset is fixed, so places with daylight saving time will see statistics shift by an hour for part of the
year.

## Rebuilding and re-exporting

```bash
python app/db.py          # rebuild data/foundfm.db from the CSV + the edit log
```

To bring in newer scrobbles, export again, replace the CSV, run the command above (or restart the server).
Ids stay stable and your edits are replayed; check **History** for edits that no longer apply.

## Tests

```bash
python -m unittest discover -s tests          # edit-log engine
```

`tests/e2e_admin.py` exercises the admin API against a **throwaway instance**; its header explains how to start
one. Never run it against your real data folder.

## Files

```
app/server.py       HTTP server, read API, images, admin routes
app/db.py           CSV -> SQLite, replays the edit log, stable ids
app/edits.py        edit log, undo, rebuild
app/admin.py        edit requests, clean-up queues, custom images
app/mb.py           MusicBrainz harvester (1 request per second)
app/config.py       settings
app/static/         the web app (index.html, app.js, admin.js, style.css)
tests/              unit tests and the admin end-to-end check
docs/architecture.md
AGENTS.md           instructions for an AI agent handling an export
data/               your private library (git-ignored, never commit it)
```

## Privacy

All data stays in `data/` and the CSV, both git-ignored. The only outgoing requests are to musicbrainz.org
(names and your `contact`), coverartarchive.org / archive.org (MusicBrainz ids), and api.deezer.com (artist and
album names). Nothing is sent when you only browse already-cached pages. The server refuses requests with a foreign
`Host` header and requires a local token for every write.

## License

MIT, see [LICENSE](LICENSE).
