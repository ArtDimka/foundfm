"""FoundFM settings. Environment variables win, then data/config.json, then the defaults below.

  csv                    path to the Last.fm export (default: newest recenttracks-*.csv in the project folder)
  username               returned by /api/summary (default: taken from the CSV file name)
  timezone               IANA name the browser uses to show times, e.g. "Europe/Berlin" (default UTC)
  timezone_offset_hours  fixed UTC offset used for per-day / per-hour statistics (default 0)
  contact                e-mail or URL put in the User-Agent of MusicBrainz requests; required by MusicBrainz.
                         Without it the MusicBrainz lookups are switched off.
  port                   default 8790
  spotify_client_id      Client ID of your own Spotify app; turns on Spotify scrobbling (see README)
  spotify_poll_minutes   how often to ask Spotify for recently played tracks (default 10)
  discogs_token          Discogs personal access token; turns on the Discogs fallback for artists and albums
                         MusicBrainz has no match for (see README). Without it nothing is sent to Discogs.
"""
import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ["FOUNDFM_DATA"]) if os.environ.get("FOUNDFM_DATA") else ROOT / "data"

_ENV = {"csv": "FOUNDFM_CSV", "username": "FOUNDFM_USERNAME", "timezone": "FOUNDFM_TZ",
        "timezone_offset_hours": "FOUNDFM_TZ_OFFSET_HOURS", "contact": "FOUNDFM_CONTACT", "port": "FOUNDFM_PORT",
        "spotify_client_id": "FOUNDFM_SPOTIFY_CLIENT_ID", "spotify_poll_minutes": "FOUNDFM_SPOTIFY_POLL_MINUTES",
        "discogs_token": "FOUNDFM_DISCOGS_TOKEN"}


def _load():
    cfg = {"timezone": "UTC", "timezone_offset_hours": 0, "contact": None, "port": 8790, "username": None, "csv": None,
           "spotify_client_id": None, "spotify_poll_minutes": 10, "discogs_token": None}
    f = DATA / "config.json"
    if f.exists():
        cfg.update(json.loads(f.read_text(encoding="utf-8")))
    for key, var in _ENV.items():
        if os.environ.get(var):
            cfg[key] = os.environ[var]
    cfg["port"] = int(cfg["port"])
    cfg["timezone_offset_hours"] = float(cfg["timezone_offset_hours"])
    cfg["spotify_poll_minutes"] = max(float(cfg["spotify_poll_minutes"]), 1.0)
    return cfg


CFG = _load()


def csv_path() -> Path:
    if CFG["csv"]:
        return Path(CFG["csv"])
    found = sorted(ROOT.glob("recenttracks-*.csv"), key=lambda p: p.stat().st_mtime, reverse=True)
    return found[0] if found else ROOT / "recenttracks.csv"


def username() -> str:
    if CFG["username"]:
        return CFG["username"]
    m = re.match(r"recenttracks-(.+?)(?:-\d{9,})?\.csv$", csv_path().name)
    return m.group(1) if m else "listener"
