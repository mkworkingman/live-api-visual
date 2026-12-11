"""Live aircraft: a world snapshot from OpenSky, fresher local data from adsb.lol.

The browser only talks to this module. Everything is converted to SI units
(meters, m/s, degrees) and sent as compact rows:

    [id, callsign, lat, lon, altitude_m, heading_deg, speed_mps, vertical_rate_mps, timestamp_s]

`id` is the 24-bit ICAO address in lowercase hex, which both providers use.
"""

import asyncio
import json
import logging
import os
import time
from contextlib import suppress

import httpx
from dotenv import load_dotenv
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))
log = logging.getLogger("planes")

router = APIRouter(prefix="/planes")

OPENSKY_STATES = "https://opensky-network.org/api/states/all"
OPENSKY_TOKEN = (
    "https://auth.opensky-network.org/auth/realms/opensky-network"
    "/protocol/openid-connect/token"
)
ADSB_POINT = "https://api.adsb.lol/v2/point/{lat}/{lon}/{radius}"
ADSB_ROUTESET = "https://api.adsb.lol/api/0/routeset"

FT = 0.3048
KNOT = 0.514444
FPM = FT / 60

# A world request costs 4 credits. Anonymous users get 400 a day, accounts 4000.
# These intervals stay inside those budgets. A 429 backs off for longer.
INTERVAL_ANON = 900
INTERVAL_AUTH = 90

NEAR_TTL = 4  # seconds a local query is shared between clients
ROUTE_TTL = 600
ROUTE_FAIL_TTL = 60


class World:
    """Latest world snapshot plus the SSE subscribers waiting for the next one."""

    def __init__(self):
        self.payload: str | None = None  # JSON string, ready to send
        self.updated = 0.0
        self.subscribers: set[asyncio.Queue[str]] = set()
        self.error: str | None = None


world = World()
near_cache: dict[tuple, tuple[float, list]] = {}
route_cache: dict[str, tuple[float, dict | None]] = {}


def _round(v: float | None, n: int) -> float | None:
    return None if v is None else round(v, n)


def _opensky_row(s: list) -> list | None:
    # s: icao24, callsign, country, time_position, last_contact, lon, lat,
    #    baro_alt, on_ground, velocity, true_track, vertical_rate, ..., geo_alt
    if s[8] or s[5] is None or s[6] is None or s[9] is None or s[10] is None:
        return None
    alt = s[13] if s[13] is not None else s[7]
    return [
        s[0],
        (s[1] or "").strip(),
        round(s[6], 4),
        round(s[5], 4),
        _round(alt, 0) or 0,
        round(s[10]),
        round(s[9], 1),
        _round(s[11], 1) or 0,
        s[3] or s[4],
    ]


def _adsb_row(a: dict, now: float) -> list | None:
    alt = a.get("alt_geom", a.get("alt_baro"))
    if alt == "ground" or a.get("lat") is None or a.get("lon") is None:
        return None
    heading = a.get("track", a.get("true_heading"))
    if heading is None or a.get("gs") is None:
        return None
    vrate = a.get("baro_rate", a.get("geom_rate")) or 0
    return [
        a["hex"].lower(),
        (a.get("flight") or "").strip(),
        round(a["lat"], 4),
        round(a["lon"], 4),
        round((alt or 0) * FT),
        round(heading),
        round(a["gs"] * KNOT, 1),
        round(vrate * FPM, 1),
        round(now - (a.get("seen_pos") or 0)),
    ]


async def _opensky_token(client: httpx.AsyncClient, state: dict) -> str | None:
    cid, secret = os.getenv("OPENSKY_CLIENT_ID"), os.getenv("OPENSKY_CLIENT_SECRET")
    if not cid or not secret:
        return None
    if state.get("token") and time.time() < state["expires"] - 30:
        return state["token"]
    r = await client.post(
        OPENSKY_TOKEN,
        data={
            "grant_type": "client_credentials",
            "client_id": cid,
            "client_secret": secret,
        },
    )
    r.raise_for_status()
    body = r.json()
    state["token"] = body["access_token"]
    state["expires"] = time.time() + body.get("expires_in", 300)
    return state["token"]


async def _broadcast(rows: list, source_time: float):
    world.payload = json.dumps(
        {"source": "opensky", "now": time.time(), "updated": source_time, "planes": rows},
        separators=(",", ":"),
    )
    world.updated = time.time()
    world.error = None
    for q in list(world.subscribers):
        if q.full():  # slow client: drop its old message, keep the newest
            with suppress(asyncio.QueueEmpty):
                q.get_nowait()
        q.put_nowait(world.payload)


async def poll_world(client: httpx.AsyncClient):
    """Background task: refresh the world snapshot within OpenSky's quota."""
    auth: dict = {}
    while True:
        wait = INTERVAL_AUTH if os.getenv("OPENSKY_CLIENT_ID") else INTERVAL_ANON
        try:
            token = await _opensky_token(client, auth)
            headers = {"Authorization": f"Bearer {token}"} if token else {}
            r = await client.get(OPENSKY_STATES, headers=headers, timeout=60)
            if r.status_code == 429:
                wait = int(r.headers.get("X-Rate-Limit-Retry-After-Seconds", 3600))
                world.error = "OpenSky daily quota used up"
                log.warning("OpenSky rate limited, retrying in %ss", wait)
            else:
                r.raise_for_status()
                data = r.json()
                rows = [row for s in data.get("states") or [] if (row := _opensky_row(s))]
                await _broadcast(rows, data.get("time") or time.time())
                log.info(
                    "OpenSky: %d planes, %s credits left",
                    len(rows),
                    r.headers.get("X-Rate-Limit-Remaining"),
                )
        except (httpx.HTTPError, ValueError, KeyError) as e:
            world.error = f"OpenSky unreachable: {type(e).__name__}"
            log.warning("OpenSky failed: %r", e)
            wait = 60
        await asyncio.sleep(wait)


@router.get("")
async def snapshot():
    """Latest world snapshot (same body as an SSE message)."""
    if world.payload is None:
        raise HTTPException(503, world.error or "first snapshot not ready yet")
    return StreamingResponse(iter([world.payload]), media_type="application/json")


@router.get("/stream")
async def stream(request: Request):
    """SSE: the current snapshot right away, then one message per refresh."""
    q: asyncio.Queue[str] = asyncio.Queue(maxsize=1)
    if world.payload:
        q.put_nowait(world.payload)
    world.subscribers.add(q)

    async def events():
        try:
            while not await request.is_disconnected():
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=15)
                    yield f"event: planes\ndata: {msg}\n\n"
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            world.subscribers.discard(q)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.get("/near")
async def near(request: Request, lat: float, lon: float, radius_nm: float = 150):
    """Fresh positions around a point (adsb.lol), for the area the camera looks at."""
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise HTTPException(422, "bad coordinates")
    radius = int(min(max(radius_nm, 10), 250))
    # Snap to a grid so nearby viewers share one upstream request.
    key = (round(lat, 0), round(lon, 0), radius // 25)
    hit = near_cache.get(key)
    if hit and time.time() - hit[0] < NEAR_TTL:
        return {"source": "adsb.lol", "now": time.time(), "planes": hit[1]}
    try:
        r = await request.app.state.http.get(
            ADSB_POINT.format(lat=key[0], lon=key[1], radius=min(250, (key[2] + 1) * 25 + 100))
        )
        r.raise_for_status()
        now = time.time()
        rows = [row for a in r.json().get("ac", []) if (row := _adsb_row(a, now))]
    except (httpx.HTTPError, ValueError, KeyError):
        raise HTTPException(502, "adsb.lol unreachable")
    near_cache[key] = (time.time(), rows)
    if len(near_cache) > 200:
        for k in [k for k, v in near_cache.items() if time.time() - v[0] > 60]:
            del near_cache[k]
    return {"source": "adsb.lol", "now": time.time(), "planes": rows}


def _airport(a: dict | None) -> dict | None:
    if not a or a.get("lat") is None or a.get("lon") is None:
        return None
    return {
        "code": a.get("icao") or a.get("iata") or "",
        "name": a.get("name") or "",
        "city": a.get("location") or "",
        "lat": a["lat"],
        "lon": a["lon"],
    }


@router.get("/route/{callsign}")
async def route(callsign: str, request: Request, lat: float, lon: float):
    """Likely origin and destination of a flight, from adsb.lol's crowd-sourced routes.

    Returns `{"route": null}` when unknown. It is a best guess, not a schedule.
    """
    callsign = callsign.strip().upper()
    if not callsign.isalnum() or len(callsign) > 8:
        raise HTTPException(422, "bad callsign")
    hit = route_cache.get(callsign)
    if hit and time.time() < hit[0]:
        return {"route": hit[1]}

    result, ttl = None, ROUTE_FAIL_TTL
    try:
        r = await request.app.state.http.post(
            ADSB_ROUTESET, json={"planes": [{"callsign": callsign, "lat": lat, "lng": lon}]}
        )
        if r.status_code == 200 and r.content:
            items = r.json()
            item = items[0] if isinstance(items, list) and items else None
            airports = (item or {}).get("_airports") or []
            if len(airports) >= 2:
                origin, dest = _airport(airports[0]), _airport(airports[-1])
                if origin and dest:
                    result = {
                        "origin": origin,
                        "destination": dest,
                        "stops": [a for a in map(_airport, airports[1:-1]) if a],
                        "plausible": bool(item.get("plausible", True)),
                    }
                    ttl = ROUTE_TTL
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        pass
    route_cache[callsign] = (time.time() + ttl, result)
    return {"route": result}
