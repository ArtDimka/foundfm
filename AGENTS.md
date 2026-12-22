# Instructions for an AI agent: handling a Last.fm export or Spotify history

Read this when the user hands you a file downloaded from <https://lastfm.ghan.nl/export/> (or asks you to
get one) and wants it in FoundFM, or brings Spotify's streaming history files (section 7). FoundFM also scrobbles
Spotify live once connected (README, *Spotify scrobbling*); that needs no agent work beyond keeping the server
running. Work through it in order and report real results, never assumed ones.

## 0. Ground rules

- **Never delete or overwrite the user's data.** Copy first. Anything you replace goes to an archive folder
  (for example `archive/` next to it, or the user's own convention), not the bin.
- `data/` and every `*.csv` are private and git-ignored. Never commit, upload or print scrobble contents beyond
  a couple of sample rows.
- FoundFM talks to musicbrainz.org with a hard limit of **one request per second**. Do not call
  musicbrainz.org yourself while the server runs, and never start a second server instance without
  `FOUNDFM_NO_MB=1`. A second instance also needs `FOUNDFM_NO_SPOTIFY=1` (a copied Spotify login would poll and
  rotate the real instance's tokens) and `FOUNDFM_NO_EXT=1`, `FOUNDFM_NO_DISCOGS=1`, `FOUNDFM_NO_DEEZER=1` (no duplicate Deezer / iTunes / Discogs
  lookups) and `FOUNDFM_NO_DISCOVERY=1` (no playlist discovery requests).
- To look entities up again while the server runs, queue them in the server instead of calling MusicBrainz:
  `POST /api/admin/refresh {"kind": "track", "id": N, "bulk": true}` (admin token; bulk requests wait behind the
  user's own **Refresh data** clicks, and the queue lives in memory, so re-queue after a restart).
  `python app/mb.py mismatched N` lists candidates without any network request.
- `python app/mb.py recheck N` is a MusicBrainz caller of its own: stop the server (and its autostart) first, keep N
  small (20 or so), and start the server again afterwards.
- The server may already run under an autostart (check `GET http://127.0.0.1:8790/api/summary` first). Then restart it
  through that, do not start another copy on the same port.
- Settings live in `data/config.json` or environment variables (see README). Do not invent a `contact`; ask the user for
  theirs if MusicBrainz lookups are wanted.

## 1. If you must create the export yourself

1. Open `https://lastfm.ghan.nl/export/` in a browser.
2. Type the Last.fm username in *Username*. Leave *Type* = Scrobbles and *Format* = CSV.
3. Press *Export*. A counter "N of M pages" appears; about 200 scrobbles per page, roughly one minute per
   60,000 scrobbles. For accounts above ~150k scrobbles use Firefox.
4. Wait until the counter disappears and the download finishes.
5. If the page errors immediately, the exporter's API key may have been revoked (API keys need Last.fm Pro since
   2026-12-01). Tell the user; do not retry in a loop.

## 2. Identify and check the file

The browser saves it as `recenttracks-<username>-<number>.csv`. Chrome sometimes leaves it as
`…csv.crdownload` and never renames it, but the content is complete.

Checks (use Python with the `csv` module, not line counting: fields contain commas, quotes and sometimes newlines):

- The header is exactly `uts,utc_time,artist,artist_mbid,album,album_mbid,track,track_mbid`. If the file is JSON,
  stop: FoundFM needs the CSV format, export again.
- Every `uts` is an integer. Report the row count, the first and last timestamp, and the number of rows with an empty
  album (typically about a third).
- **Do not de-duplicate.** Around 2% of rows share a timestamp with another row; they are real scrobbles.

## 3. Put it in place

1. Copy the file (do not move it) into the project folder as `recenttracks-<username>.csv`
   (drop the `-<number>` and the `.crdownload`). Keep the original download untouched.
2. If a library already exists (`data/foundfm.db`), first copy `data/foundfm.db`, `data/ids.db`, `data/edits.db`,
   `data/spotify.db`, `data/mb.db`, `data/ext.db`, `data/discogs.db`, `data/deezer.db` and `data/playlists.db` to a dated folder under `backups/` (git-ignored; README, *Backups*). Never
   delete `ids.db` (it keeps entity ids stable for the MusicBrainz data and images) or `spotify.db` (Spotify plays
   that cannot be fetched again) or `playlists.db` (it knows which Spotify playlists FoundFM created).
3. If a CSV with that name already exists, archive the old one before replacing it.
4. For a first run, create `data/config.json` with the user's `timezone`, `timezone_offset_hours` and optionally
   `contact` (README, *Configuration*). Ask rather than guess the timezone.

## 4. Build and verify

```bash
python -m unittest discover -s tests     # should pass before you touch real data
python app/db.py                          # rebuild from the CSV + edit log
python app/server.py                      # run in the background, port 8790 (unless an autostart already runs it)
```

Then verify with real output:

- `GET http://127.0.0.1:8790/api/summary`: `total` must equal the CSV row count (`skipped` should be 0). For a
  re-export, report how many scrobbles are new compared with the backup.
- Open `http://127.0.0.1:8790/#/` and check that it loads without an error banner.
- For a re-export over an existing library, open `GET /api/admin/history`: any edit whose `status` starts with `skipped`
  no longer matches the data (for example its artist was renamed on Last.fm). List them for the user; do not
  delete them.

## 5. What to tell the user

Report: rows imported, date range, new scrobbles since last time (if any), skipped edits (if any), where the backup
is, how many Spotify scrobbles the library has (`spotify` in `/api/summary`) if Spotify is used, whether MusicBrainz lookups are on (a `contact` is configured) and how many are done (`/api/mb`:
`done`, `total`, `max_requests_in_1s` must be 1). Mention that the full MusicBrainz harvest takes days and that
the interface improves as it fills.

## 6. Do not

- Do not edit `data/foundfm.db` directly; the next rebuild would discard it. Use the Clean-up / Edit mode (or
  `/api/admin/ops` with the token: `merge`, `rename`, `set_album`, `hide`, `relink`) so the change is logged and
  undoable. A track, album or artist filed under the wrong name is fixed with `relink` (see `POST mb-lookup` in
  docs/architecture.md), never by hand-editing the CSV or the database.
- Do not commit or push `data/`, `*.csv`, screenshots of the user's listening, or the contact e-mail.
- Do not expose the server beyond `127.0.0.1`.

## 7. Spotify streaming history files

The user requests them at Spotify (Account → Privacy → *Extended streaming history*) and gets a zip.

1. Unzip into a new folder; only `Streaming_History_Audio_*.json` matter (video and podcast files are ignored).
2. Back up `data/spotify.db` first (section 3).
3. Import: with the server running, use **Settings → Spotify** (drop the files) or
   `python app/spotify.py import <folder>`; both store the plays and rebuild the library. Importing the same files
   again adds nothing.
4. Report `added`, `already` (same play already in the CSV or seen live) and `not_counted` (shorter than Last.fm's
   rule allows), and the new `spotify` count from `/api/summary`.
