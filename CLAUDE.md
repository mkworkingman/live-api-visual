# CLAUDE.md

## Project

**live-api-visual** is an interactive 3D model of planet Earth that shows live data on the globe: planes, ships, satellites, weather, earthquakes and other real-world events, updated in real time.

## Current state

Only the skeleton exists. The globe, data integrations and streaming described below are **planned, not built**.

- `web/`: Next.js 16, React 19, TypeScript, Tailwind 4 (App Router). The page is a placeholder.
- `server/`: FastAPI with `/health` and some in-memory `/items` practice endpoints.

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
| Ships | AISStream.io (needs API key) | Upstream WebSocket |
| Satellites | CelesTrak orbital elements | Fetch a few times a day; compute positions locally (SGP4, e.g. `satellite.js`) |
| Earthquakes | USGS GeoJSON feeds | Poll about once a minute |
| Weather | Open-Meteo; NASA GIBS for imagery | Poll every 10+ minutes |
| Natural events | NASA EONET (storms, volcanoes), NASA FIRMS (fires) | Poll every 10+ minutes |

## Potential flights (idea, not scoped)

Show where flights *could* go, next to where planes currently are: possible routes from a selected airport, great-circle arcs, or a projected path for an airborne plane. Anything predicted must look clearly different from live data.

## 3D globe

The rendering library is not chosen yet. Options:

- **CesiumJS**: real geospatial globe with terrain, imagery and time-based positions. Suggested starting point.
- **three.js / react-three-fiber**: full visual control, but geographic math is up to us.
- **globe.gl**: quickest to prototype.

The globe is client-only, so load it from a Client Component without server rendering.

## Conventions

- Commit directly to `main`.
- Keep secrets in `server/.env` (git-ignored). Never expose them through `NEXT_PUBLIC_*` variables.
- Coordinates are WGS84 degrees; store units in SI and convert only for display.
- With thousands of moving objects, batch updates, filter by viewport and interpolate between updates. Don't put per-object positions in React state.
- Show data age per layer so stale data isn't mistaken for live.
- Next.js, React and Tailwind versions here are recent; check current docs before relying on remembered APIs.

## Suggested build order

1. Globe rendering in `web/`
2. Earthquakes end to end (free, simple, low volume) with SSE
3. Satellites
4. Planes
5. Ships over WebSocket
6. Weather and natural events
7. Potential flights
