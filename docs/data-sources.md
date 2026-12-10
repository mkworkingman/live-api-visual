# Data sources

Free APIs for the globe, and which ones to build first.

> Saved 2026-12-10 from research notes. Limits and terms change, so check each provider's docs before integrating. Entries marked **(unverified)** came from memory and weren't looked up.

## Suggested plan

| Order | Layer | Source | Why |
| --- | --- | --- | --- |
| 1 | Earthquakes | USGS | No key and little data, so it's the easiest way to get the whole backend → SSE → globe pipeline working |
| 2 | Satellites | CelesTrak + `satellite.js` | Thousands of moving dots from a few requests a day. Probably the best visual payoff for the effort |
| 3 | Planes | OpenSky, plus adsb.lol | OpenSky can return the whole world in one request, while adsb.lol searches by area, which suits a zoomed-in view |
| 4 | Ships | AISStream | Needs a key and a constant WebSocket with lots of messages, so do it once the rendering holds up |
| 5 | Flight route on click | adsb.lol routeset | Click a plane and see an arc from its origin to its destination |

For satellites, FastAPI fetches and caches the orbital data and the browser calculates positions. The browser never calls a provider directly.

**Later:** wildfires (FIRMS), a weather overlay, SondeHub balloons.

**Skip for now:**

- Schedules and fares: the free tiers are too small.
- OpenFlights routes: the data is years out of date.
- Lightning: there's no official public API.
- Trains, buses and bikes: too local to show up on a whole-Earth view.

## Planes (ADS-B)

| Source | Notes |
| --- | --- |
| [adsb.lol](https://api.adsb.lol) | Community-run. No rate limits at the moment, though a key earned by feeding data may be required later. Drop-in replacement for the ADSBExchange Rapid API. Query by area: `api.adsb.lol/v2/lat/51.47/lon/-0.45/dist/50`. Easiest to start with. |
| airplanes.live | Free tier: 1 request per second. v2 schema follows ADSBExchange's. |
| OpenSky Network | Works without an account at lower limits. Accounts use OAuth2 client credentials (password login was dropped on 2026-03-18). Research and non-commercial use only. Historical data is free through a Trino SQL interface. |

Avoid ADS-B Exchange: no free self-serve tier (starts at $10 for 10,000 requests a month).

## Ships (AIS)

| Source | Notes |
| --- | --- |
| aisstream.io | Free key. Connect to `wss://stream.aisstream.io/v0/stream` and send a JSON subscription with bounding boxes, plus optional MMSI and message-type filters. |
| AISHub **(unverified)** | Data in exchange for feeding your own receiver. |
| Digitraffic **(unverified)** | Free AIS for Finnish and Baltic waters, no key. |

Little else in AIS is free. MyShipTracking, for example, is credit-metered with only a short trial.

## Satellites

| Source | Notes |
| --- | --- |
| CelesTrak | Free GP endpoint, no key. Returns orbital elements (TLE/OMM), not positions: compute them with `satellite.js` (JS) or `sgp4` (Python). Fetch every few hours. |
| N2YO | Free, limited by transaction count. Returns positions, passes and "what's above me" directly. |
| TLE API (tle.ivanstanojevic.me) | Listed in NASA's API catalog. CelesTrak data as JSON, updated daily. |
| wheretheiss.at, Open Notify **(unverified)** | ISS only, no key. Open Notify: `api.open-notify.org/iss-now.json`. |

## Other ideas

All **(unverified)**.

### Moving things

| Layer | Source | Notes |
| --- | --- | --- |
| Weather balloons | SondeHub | Free live radiosonde tracks. |
| Trains and transit | Digitraffic, transport.rest, GTFS-Realtime feeds | Finland, Germany, and many cities (e.g. Budapest's BKK). |
| Rocket launches | Launch Library 2 (The Space Devs) | Upcoming and past launches with pad locations. About 15 requests an hour, so cache it. |
| Amateur radio | aprs.fi | Free with a key. Ham stations, cars, some balloons. |
| Shared bikes | CityBikes | Hundreds of networks with live station availability. |

### Natural events

| Layer | Source | Notes |
| --- | --- | --- |
| Earthquakes | USGS GeoJSON feeds | No key, updated every minute. |
| Lightning | Blitzortung | Live WebSocket. Community-run with no official public API; check terms. |
| Wildfires | NASA FIRMS | Free key, satellite-detected hotspots. |
| Weather radar | RainViewer | Free radar tiles that can be animated. |
| Weather | Open-Meteo | No key, forecasts for any coordinate. |
| Storms and disasters | NOAA NHC, GDACS | Hurricane tracks and cones; floods, cyclones, volcanoes. |
| Aurora and space weather | NOAA SWPC | JSON feeds for the aurora oval and Kp index. |

### Static or slow layers

| Layer | Source | Notes |
| --- | --- | --- |
| Air quality | OpenAQ | Free key. |
| Ocean buoys | NOAA NDBC | |
| Volcanoes | Smithsonian GVP | Weekly activity reports. |

For a portfolio, the research suggested planes, ships, satellites, earthquakes, lightning and radar: together they show real-time WebSockets, client-side orbit propagation and tile layers.

## Possible flights (A → B)

### Route network (static)

| Source | Notes |
| --- | --- |
| OpenFlights | No key. About 67,000 airport pairs with aircraft types, plus airport coordinates. Route file not updated since around 2014 **(unverified)**: fine for drawing arcs, not for whether a route exists today. |
| AeroSCOPE | Fresher open dataset built from Wikipedia airport pages and other open data. |

### Actual flights

| Source | Notes |
| --- | --- |
| OpenSky `/flights/departure`, `/flights/arrival` **(unverified)** | Query by airport ICAO and time range, filter by `estArrivalAirport`. Previous day or older only. |
| adsb.lol routeset | Send a live plane's callsign, get its likely origin and destination. |

### Schedules (future flights)

| Source | Free tier |
| --- | --- |
| AeroDataBox | 400 units on API.market (endpoints cost different amounts). Departure/arrival boards, destination statistics. |
| Aviationstack | 100 requests a month, non-commercial only. |
| FlightAware AeroAPI | Personal tier: up to $5 of free usage a month ($10 if you feed ADS-B data). |

### Fares

Mostly closed off. Amadeus disabled self-service keys around 2026-07-17 and Kiwi.com Tequila is invite-only. Travelpayouts (Aviasales) still offers cached prices to affiliates **(unverified)**.
