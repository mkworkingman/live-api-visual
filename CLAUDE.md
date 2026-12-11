# CLAUDE.md

## Project

**live-api-visual** is an interactive 3D model of planet Earth that shows live data on the globe: planes, ships, satellites, weather, earthquakes and other real-world events, updated in real time.

## Current state

The interactive globe works. The data integrations and streaming described below are **planned, not built**.

- `web/`: Next.js 16, React 19, TypeScript, Tailwind 4 (App Router). The globe is in `app/Globe.tsx`, with its texture in `public/earth.jpg`.
- `server/`: FastAPI with `/health`, the GIBS tile proxy, the planes layer (`planes.py`) and the ships layer (`ships.py`).
- Planes (done): OpenSky world snapshot over SSE (`/planes/stream`, every 15 min anonymous or 90 s with `OPENSKY_CLIENT_ID`/`OPENSKY_CLIENT_SECRET` in `server/.env`, see `.env.example`), adsb.lol local data every 5 s when zoomed in (`/planes/near`), and click-to-select with a dashed origin→destination arc from adsb.lol's route guess (`/planes/route/{callsign}`; it was returning errors when built, so the UI shows "Route unknown"). Client state is in `web/app/planes/store.ts`; positions are dead-reckoned from heading and speed between updates.
- Ships (done, no key needed): Open Waters AIS (aisstream.io closed to new sign-ups and shuts down 2026-12-31). A thinned world sample from its zoom-3 vector tiles every 60 s over SSE (`/ships/stream`, decoded by `server/mvt.py`), plus every ship in a ~10 degree box around the camera when zoomed in (`/ships/near`, the free tier caps a request at 100 sq degrees). Hull-shaped icons coloured by AIS ship type; click for name, speed, heading, destination. Client state in `web/app/ships/store.ts`. Set `AIS_USER_AGENT` in `server/.env` to add your contact, as Open Waters asks.
- Satellites (done, no key needed): CelesTrak `active` group (~17,000 objects). `server/satellites.py` caches the elements on disk (`server/.cache/satellites.json`) and refreshes every 3 h, because CelesTrak answers 403 to repeated downloads inside its 2 h window; the browser loads them from `/satellites` and propagates with `satellite.js` (SGP4) in 3 ms slices per frame, then moves each point along its velocity between recomputes. Drawn at true altitude, so the geostationary belt shows as a ring at 6.6 Earth radii (max zoom is 10). Click one for altitude, speed, orbit time and its orbit line. Client state in `web/app/satellites/store.ts`.

## Commands

```powershell
# Frontend (http://localhost:3000)
cd web
npm install
npm run dev
npm run lint
npm run build

# Backend (http://localhost:8000)
cd server
py -3.14 -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
fastapi dev main.py
```

No tests are set up yet.

## Architecture (planned)

```
external APIs  ->  FastAPI (fetch, normalize, cache)  ->  SSE / WebSocket  ->  Next.js 3D globe
```

- The browser talks only to our backend, never directly to data providers. API keys stay on the server, and one upstream request serves all clients.
- Each data source is a separate module that converts provider data into a shared shape: `id`, `type`, `lat`, `lon`, `altitude` (meters), `heading`, `speed` (m/s), `timestamp` (UTC), plus source-specific `properties`.
- A failing or rate-limited source must not break the other layers.

### Transport

| Method | Use for |
| --- | --- |
| REST | Initial snapshot, details of a selected object, history |
| SSE | One-way updates: earthquakes, weather, natural events, planes |
| WebSocket | High-frequency or two-way streams: ships, viewport-based subscriptions |

Prefer SSE unless the client has to send messages over the same connection.

## Data layers

Candidate providers. Check current terms, rate limits and auth in their docs before integrating.

| Layer | Candidate source | Update style |
| --- | --- | --- |
| Planes | OpenSky Network, adsb.lol | Poll every few seconds or slower, within limits |
| Ships | Open Waters AIS (no key; AISStream is shutting down) | Poll: world tiles every minute, viewport box every few seconds |
| Satellites | CelesTrak orbital elements (done) | Fetch every 3 h; compute positions locally (SGP4, `satellite.js`) |
| Earthquakes | USGS GeoJSON feeds | Poll about once a minute |
| Weather | Open-Meteo; NASA GIBS for imagery | Poll every 10+ minutes |
| Natural events | NASA EONET (storms, volcanoes), NASA FIRMS (fires) | Poll every 10+ minutes |

## Potential flights (idea, not scoped)

Show where flights *could* go, next to where planes currently are: possible routes from a selected airport, great-circle arcs, or a projected path for an airborne plane. Anything predicted must look clearly different from live data.

## 3D globe

Built with three.js through react-three-fiber and drei. The Earth is a sphere of radius 1 with an equirectangular texture (Solar System Scope, CC BY 4.0; keep the on-page credit).

Zooming in loads sharper imagery: `app/earthTiles.ts` (`TileManager`) draws NASA GIBS Blue Marble tiles (EPSG:4326, 500 m grid, levels 3-7) as patches slightly above the sphere, only where the camera looks, with the base texture as fallback. Tiles come through the FastAPI `/tiles/{layer}/{z}/{row}/{col}` endpoint (disk-cached in `server/.cache/`, layer allow-list) via a Next.js rewrite, so the browser never calls GIBS. Detail stops at about 500 m per pixel. Keep the GIBS credit on the page.

## Conventions

- Commit directly to `main`.
- Keep secrets in `server/.env` (git-ignored). Never expose them through `NEXT_PUBLIC_*` variables.
- Coordinates are WGS84 degrees; store units in SI and convert only for display.
- With thousands of moving objects, batch updates, filter by viewport and interpolate between updates. Don't put per-object positions in React state.
- Show data age per layer so stale data isn't mistaken for live.
- Next.js, React and Tailwind versions here are recent; check current docs before relying on remembered APIs.

## Suggested build order

1. Globe rendering in `web/` (done)
2. Earthquakes end to end (free, simple, low volume) with SSE
3. Satellites
4. Planes
5. Ships over WebSocket
6. Weather and natural events
7. Potential flights
