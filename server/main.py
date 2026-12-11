import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import FastAPI, HTTPException, Response

import planes
import satellites
import ships

GIBS_URL = "https://gibs.earthdata.nasa.gov/wmts/epsg4326/best"
TILE_CACHE = Path(__file__).parent / ".cache" / "tiles"

# Only these layers can be requested, so the endpoint isn't an open proxy.
# NASA GIBS, EPSG:4326, 500 m tile matrix set: levels 0-7, 512 px tiles.
# From level 3 on the grid is 10 * 2^(z-3) columns by 5 * 2^(z-3) rows.
TILE_LAYERS = {
    "blue-marble": "BlueMarble_ShadedRelief_Bathymetry",
}
MAX_ZOOM = 7


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with httpx.AsyncClient(timeout=15) as client:
        app.state.http = client
        tasks = [
            asyncio.create_task(planes.poll_world(client)),
            asyncio.create_task(ships.poll_world(client)),
            asyncio.create_task(satellites.poll(client)),
        ]
        yield
        for t in tasks:
            t.cancel()


app = FastAPI(lifespan=lifespan)
app.include_router(planes.router)
app.include_router(ships.router)
app.include_router(satellites.router)


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/tiles/{layer}/{z}/{row}/{col}")
async def tile(layer: str, z: int, row: int, col: int):
    """Imagery tile from NASA GIBS, cached on disk. The browser never calls GIBS."""
    gibs_layer = TILE_LAYERS.get(layer)
    if gibs_layer is None:
        raise HTTPException(404, "unknown layer")
    if not 3 <= z <= MAX_ZOOM:
        raise HTTPException(404, "zoom out of range")
    scale = 2 ** (z - 3)
    if not (0 <= row < 5 * scale and 0 <= col < 10 * scale):
        raise HTTPException(404, "tile out of range")

    headers = {"Cache-Control": "public, max-age=86400"}
    path = TILE_CACHE / layer / str(z) / str(row) / f"{col}.jpeg"
    if path.exists():
        return Response(path.read_bytes(), media_type="image/jpeg", headers=headers)

    url = f"{GIBS_URL}/{gibs_layer}/default/500m/{z}/{row}/{col}.jpeg"
    try:
        upstream = await app.state.http.get(url)
    except httpx.HTTPError:
        raise HTTPException(502, "imagery source unreachable")
    if upstream.status_code != 200:
        raise HTTPException(502, f"imagery source returned {upstream.status_code}")

    def save():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(upstream.content)

    await asyncio.to_thread(save)
    return Response(upstream.content, media_type="image/jpeg", headers=headers)
