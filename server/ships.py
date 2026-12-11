"""Live ships from Open Waters AIS (openwaters.io), which needs no account or key.

AISStream, which this used first, closed to new sign-ups and shuts down on 2026-12-31.
Open Waters' free tier caps a request at 100 square degrees, so there are two feeds:

* World sample: vector tiles at zoom 3, refreshed every minute and sent over SSE.
  Low zoom levels are thinned by the provider, so this is a sample, not every ship.
* Nearby detail: a ~10 x 10 degree box around where the camera looks, fetched on request.

Rows are sent as
    [mmsi, name, lat, lon, speed_mps, heading_deg, timestamp_s, ship_type_code, destination]
"""

import asyncio
import json
import logging
import math
import os
import time
from contextlib import suppress
from datetime import datetime

import httpx
from dotenv import load_dotenv
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from mvt import decode_points

load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))
log = logging.getLogger("ships")

router = APIRouter(prefix="/ships")

API = "https://ais.openwaters.io/v1"
# Open Waters wants a User-Agent naming the app. Set AIS_USER_AGENT in server/.env to add
# your own contact (an email or URL), as their docs ask.
USER_AGENT = os.getenv("AIS_USER_AGENT", "live-api-visual/0.1 (personal non-commercial project)")
KNOT = 0.514444
WORLD_ZOOM = 3
WORLD_INTERVAL = 60
NEAR_TTL = 5
NEAR_HALF_DEG = 4.9  # box of 9.8 degrees, under the 100 square degree anonymous limit
MAX_AGE = "30m"
MAX_AGE_S = 30 * 60

subscribers: set[asyncio.Queue] = set()
world_payload: str | None = None
world_error: str | None = None
near_cache: dict[tuple, tuple[float, list]] = {}


def _row(props: dict, lat: float, lon: float, now: float) -> list | None:
    mmsi = props.get("mmsi")
    if not isinstance(mmsi, int) or props.get("kind", "vessel") != "vessel":
        return None
    sog = props.get("sog")
    speed = sog * KNOT if isinstance(sog, (int, float)) and sog < 102.3 else 0
    heading = props.get("hdg", props.get("heading", props.get("cog")))
    if not isinstance(heading, (int, float)) or heading >= 360:
        heading = props.get("cog") if isinstance(props.get("cog"), (int, float)) else 0
    ts = now - (props["age_s"] if isinstance(props.get("age_s"), (int, float)) else 0)
    return [
        str(mmsi),
        (props.get("name") or "").strip(),
        round(lat, 4),
        round(lon, 4),
        round(speed, 1),
        round(heading) % 360,
        round(ts),
        props.get("type") if isinstance(props.get("type"), int) else 0,
        (props.get("destination") or "").strip(),
    ]


def _tile_to_lonlat(z: int, x: int, y: int, px: float, py: float, extent: int):
    n = 2**z
    lon = (x + px / extent) / n * 360 - 180
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + py / extent) / n))))
    return lat, lon


async def _fetch_tile(client: httpx.AsyncClient, z: int, x: int, y: int, now: float) -> list[list]:
    r = await client.get(
        f"{API}/vessels/tiles/{z}/{x}/{y}",
        params={"kind": "vessel"},
        headers={"User-Agent": USER_AGENT},
    )
    r.raise_for_status()
    points, extent = decode_points(r.content)
    rows = []
    for px, py, props in points:
        lat, lon = _tile_to_lonlat(z, x, y, px, py, extent)
        if not (-85 <= lat <= 85 and -180 <= lon <= 180):
            continue
        if (row := _row(props, lat, lon, now)) and now - row[6] <= MAX_AGE_S:
            rows.append(row)
    return rows


def _broadcast(text: str):
    for q in list(subscribers):
        if q.full():
            with suppress(asyncio.QueueEmpty):
                q.get_nowait()
        q.put_nowait(text)


async def poll_world(client: httpx.AsyncClient):
    """Background task: one thinned world picture a minute (64 tile requests, limit is 600/min)."""
    global world_payload, world_error
    gate = asyncio.Semaphore(8)
    n = 2**WORLD_ZOOM

    async def one(x: int, y: int, now: float):
        async with gate:
            return await _fetch_tile(client, WORLD_ZOOM, x, y, now)

    while True:
        wait = WORLD_INTERVAL
        try:
            now = time.time()
            results = await asyncio.gather(
                *(one(x, y, now) for x in range(n) for y in range(n)), return_exceptions=True
            )
            failed = [r for r in results if isinstance(r, Exception)]
            ships: dict[str, list] = {}  # tiles overlap slightly at their edges
            for rows in results:
                if not isinstance(rows, Exception):
                    for row in rows:
                        ships[row[0]] = row
            if ships:
                world_payload = json.dumps(
                    {"source": "openwaters", "now": time.time(), "ships": list(ships.values())},
                    separators=(",", ":"),
                )
                world_error = f"{len(failed)} map tiles failed" if failed else None
                _broadcast(world_payload)
                log.info("Open Waters world sample: %d ships, %d tiles failed", len(ships), len(failed))
            else:
                world_error = "Open Waters unreachable"
                wait = 30
        except Exception as e:  # keep the poller alive whatever happens
            world_error = "Open Waters unreachable"
            log.warning("world poll failed: %r", e)
            wait = 30
        await asyncio.sleep(wait)


@router.get("/stream")
async def stream(request: Request):
    """SSE: the latest world sample right away, then one message a minute."""
    q: asyncio.Queue = asyncio.Queue(maxsize=1)
    if world_payload:
        q.put_nowait(world_payload)
    subscribers.add(q)

    async def events():
        try:
            while not await request.is_disconnected():
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=15)
                    yield f"event: ships\ndata: {msg}\n\n"
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            subscribers.discard(q)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.get("/near")
async def near(request: Request, lat: float, lon: float):
    """Every ship Open Waters knows in a ~10 degree box around a point."""
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise HTTPException(422, "bad coordinates")
    # Snap the centre to a 2 degree grid so nearby viewers share one upstream request.
    clat, clon = round(lat / 2) * 2, round(lon / 2) * 2
    key = (clat, clon)
    hit = near_cache.get(key)
    if hit and time.time() - hit[0] < NEAR_TTL:
        return {"source": "openwaters", "now": time.time(), "ships": hit[1]}

    south, north = max(clat - NEAR_HALF_DEG, -85), min(clat + NEAR_HALF_DEG, 85)
    west, east = max(clon - NEAR_HALF_DEG, -180), min(clon + NEAR_HALF_DEG, 180)
    try:
        r = await request.app.state.http.get(
            f"{API}/vessels",
            params={"bbox": f"{south},{west},{north},{east}", "max_age": MAX_AGE},
            headers={"User-Agent": USER_AGENT},
        )
        r.raise_for_status()
        now = time.time()
        rows = []
        for f in r.json().get("features", []):
            p = f.get("properties") or {}
            lon_, lat_ = f["geometry"]["coordinates"]
            if isinstance(p.get("seen"), str):
                with suppress(ValueError):
                    p["age_s"] = now - datetime.fromisoformat(p["seen"].replace("Z", "+00:00")).timestamp()
            if row := _row(p, lat_, lon_, now):
                rows.append(row)
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        raise HTTPException(502, "Open Waters unreachable")
    near_cache[key] = (time.time(), rows)
    if len(near_cache) > 100:
        for k in [k for k, v in near_cache.items() if time.time() - v[0] > 60]:
            del near_cache[k]
    return {"source": "openwaters", "now": time.time(), "ships": rows}
