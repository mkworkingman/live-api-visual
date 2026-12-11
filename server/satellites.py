"""Satellite orbital elements from CelesTrak. The browser computes positions with SGP4.

CelesTrak asks clients not to download the same group more than once every 2 hours, so
the result is cached on disk and refreshed every 3 hours. Rows are sent as

    [norad_id, name, intl_designator, epoch, mean_motion, eccentricity, inclination,
     raan, arg_of_pericenter, mean_anomaly, bstar, mean_motion_dot, mean_motion_ddot,
     rev_at_epoch, element_set_no, category]

category: 0 other, 1 Starlink, 2 space station, 3 navigation (GPS, Galileo, ...).
"""

import asyncio
import json
import logging
import time
from pathlib import Path

import httpx
from fastapi import APIRouter, HTTPException, Response

log = logging.getLogger("satellites")

router = APIRouter(prefix="/satellites")

URL = "https://celestrak.org/NORAD/elements/gp.php"
GROUP = "active"
CACHE = Path(__file__).parent / ".cache" / "satellites.json"
REFRESH = 3 * 3600
RETRY = 15 * 60

STATIONS = ("ISS (ZARYA)", "CSS (TIANHE)", "CSS (WENTIAN)", "CSS (MENGTIAN)")
NAVIGATION = ("GPS ", "NAVSTAR", "GALILEO", "GSAT0", "BEIDOU", "GLONASS", "COSMOS 2", "QZS", "IRNSS", "NVS-")

state: dict = {"body": None, "fetched_at": 0.0, "error": None}


def _category(name: str) -> int:
    if name.startswith("STARLINK"):
        return 1
    if name in STATIONS:
        return 2
    # "COSMOS 2xxx" covers many military craft; only the GLONASS ones are navigation.
    if name.startswith(NAVIGATION) and (not name.startswith("COSMOS 2") or "GLONASS" in name):
        return 3
    return 0


def _slim(omm: list[dict]) -> list[list]:
    rows = []
    for o in omm:
        try:
            name = o["OBJECT_NAME"]
            rows.append(
                [
                    o["NORAD_CAT_ID"],
                    name,
                    o["OBJECT_ID"],
                    o["EPOCH"],
                    o["MEAN_MOTION"],
                    o["ECCENTRICITY"],
                    o["INCLINATION"],
                    o["RA_OF_ASC_NODE"],
                    o["ARG_OF_PERICENTER"],
                    o["MEAN_ANOMALY"],
                    o["BSTAR"],
                    o["MEAN_MOTION_DOT"],
                    o["MEAN_MOTION_DDOT"],
                    o["REV_AT_EPOCH"],
                    o["ELEMENT_SET_NO"],
                    _category(name),
                ]
            )
        except KeyError:
            continue  # skip a malformed record, keep the rest
    return rows


def _publish(rows: list[list], fetched_at: float):
    state["body"] = json.dumps(
        {"fetched_at": fetched_at, "group": GROUP, "sats": rows}, separators=(",", ":")
    )
    state["fetched_at"] = fetched_at
    state["error"] = None


def _load_cache():
    try:
        saved = json.loads(CACHE.read_text())
        _publish(saved["sats"], saved["fetched_at"])
    except (OSError, ValueError, KeyError):
        pass


async def poll(client: httpx.AsyncClient):
    """Background task: keep the element sets fresh without hammering CelesTrak."""
    _load_cache()
    while True:
        age = time.time() - state["fetched_at"]
        if state["body"] is not None and age < REFRESH:
            await asyncio.sleep(REFRESH - age)
            continue
        wait = RETRY
        try:
            r = await client.get(
                URL,
                params={"GROUP": GROUP, "FORMAT": "json"},
                headers={"User-Agent": "live-api-visual/0.1 (personal non-commercial project)"},
                timeout=90,
            )
            r.raise_for_status()
            rows = _slim(r.json())  # not JSON when CelesTrak says "no new data"
            if not rows:
                raise ValueError("empty element list")
            now = time.time()
            _publish(rows, now)
            CACHE.parent.mkdir(parents=True, exist_ok=True)
            CACHE.write_text(json.dumps({"fetched_at": now, "sats": rows}, separators=(",", ":")))
            log.info("CelesTrak: %d satellites", len(rows))
            wait = REFRESH
        except (httpx.HTTPError, ValueError) as e:
            state["error"] = "CelesTrak unreachable"
            log.warning("CelesTrak failed: %r", e)
        await asyncio.sleep(wait)


@router.get("")
async def satellites():
    if state["body"] is None:
        raise HTTPException(503, state["error"] or "first download not finished yet")
    return Response(
        state["body"],
        media_type="application/json",
        headers={"Cache-Control": "public, max-age=600"},
    )
