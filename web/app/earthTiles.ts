import {
  BufferGeometry,
  Float32BufferAttribute,
  Frustum,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  SRGBColorSpace,
  Sphere,
  Texture,
  TextureLoader,
  Vector3,
} from "three";

// NASA GIBS EPSG:4326 tile grid, served through our backend (/tiles -> FastAPI).
// Level z tiles are 288 / 2^z degrees square; from level 3 the grid is
// 10 * 2^(z-3) columns by 5 * 2^(z-3) rows, starting at lon -180, lat 90.
const LAYER = "blue-marble";
const MIN_ZOOM = 3;
const MAX_ZOOM = 7;
const TILE_PX = 512;
const SEGMENTS = 16;
const MAX_IN_FLIGHT = 8;
const MAX_CACHED = 400;
const RETRY_MS = 10_000;
const UPDATE_MS = 100;

const DEG = Math.PI / 180;
const tileDegrees = (z: number) => 288 / 2 ** z;
const keyOf = (z: number, row: number, col: number) => `${z}/${row}/${col}`;

// Same longitude/latitude to xyz mapping as three's SphereGeometry:
// lon 0 on +x, north on +y, east toward -z.
function surfacePoint(lat: number, lon: number, radius: number, out: Vector3) {
  const cosLat = Math.cos(lat * DEG);
  return out.set(
    radius * Math.cos(lon * DEG) * cosLat,
    radius * Math.sin(lat * DEG),
    -radius * Math.sin(lon * DEG) * cosLat,
  );
}

function tileGeometry(z: number, row: number, col: number) {
  const size = tileDegrees(z);
  const lon0 = -180 + col * size;
  const lat0 = 90 - row * size;
  // Higher levels sit slightly above lower ones so they win the depth test.
  const radius = 1 + (z - 2) * 1e-4;
  const n = SEGMENTS;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const p = new Vector3();
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      surfacePoint(lat0 - (j / n) * size, lon0 + (i / n) * size, radius, p);
      positions.push(p.x, p.y, p.z);
      p.normalize();
      normals.push(p.x, p.y, p.z);
      uvs.push(i / n, 1 - j / n);
    }
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      const b = a + 1;
      const c = a + n + 1;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new Float32BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

type Bounds = { center: Vector3; sphere: Sphere; angularRadius: number };

function tileBounds(z: number, row: number, col: number): Bounds {
  const size = tileDegrees(z);
  const lon0 = -180 + col * size;
  const lat0 = 90 - row * size;
  const center = surfacePoint(lat0 - size / 2, lon0 + size / 2, 1, new Vector3());
  let farthest = 0;
  let angular = 0;
  const p = new Vector3();
  for (const [dy, dx] of [
    [0, 0], [0, 0.5], [0, 1], [0.5, 0], [0.5, 1], [1, 0], [1, 0.5], [1, 1],
  ]) {
    surfacePoint(lat0 - dy * size, lon0 + dx * size, 1, p);
    farthest = Math.max(farthest, p.distanceTo(center));
    angular = Math.max(angular, Math.acos(Math.min(1, p.dot(center))));
  }
  return {
    center,
    sphere: new Sphere(center, farthest * 1.05),
    angularRadius: angular,
  };
}

type Entry = {
  key: string;
  z: number;
  row: number;
  col: number;
  status: "loading" | "ready" | "error";
  retryAt: number;
  lastUsed: number;
  mesh?: Mesh;
};

/** Loads and shows GIBS tiles over the base globe, only where the camera looks. */
export class TileManager {
  readonly group = new Group();
  private entries = new Map<string, Entry>();
  private bounds = new Map<string, Bounds>();
  private queue: Entry[] = [];
  private inFlight = 0;
  private loader = new TextureLoader();
  private frustum = new Frustum();
  private matrix = new Matrix4();
  private camDir = new Vector3();
  private lastCam = new Vector3(NaN, 0, 0);
  private lastUpdate = 0;
  private lastSize = "";
  private dirty = true;
  private anisotropy = 8;
  private disposed = false;

  setAnisotropy(value: number) {
    this.anisotropy = Math.min(8, value);
  }

  update(camera: PerspectiveCamera, viewportHeightPx: number, now: number) {
    const sizeKey = `${camera.fov}/${viewportHeightPx}`;
    const moved = camera.position.distanceToSquared(this.lastCam) > 1e-10;
    if (!this.dirty && !moved && sizeKey === this.lastSize) return;
    if (now - this.lastUpdate < UPDATE_MS) return;
    this.lastUpdate = now;
    this.lastCam.copy(camera.position);
    this.lastSize = sizeKey;
    this.dirty = false;
    this.disposed = false;

    const distance = camera.position.length();
    // The coarsest level is always drawn, so the globe looks the same at every zoom.
    const zoom = Math.max(MIN_ZOOM, this.targetZoom(camera, distance, viewportHeightPx));

    const wanted: Entry[] = [];
    const wantedKeys = new Set<string>();
    camera.updateMatrixWorld();
    this.matrix.copy(camera.matrixWorld).invert();
    this.matrix.premultiply(camera.projectionMatrix);
    this.frustum.setFromProjectionMatrix(this.matrix);
    this.camDir.copy(camera.position).normalize();
    const horizon = Math.acos(Math.min(1, 1 / distance));
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 10; col++) {
        this.collect(MIN_ZOOM, row, col, zoom, horizon, wantedKeys, wanted);
      }
    }

    // Lower levels first: they are the fallback while finer tiles load.
    wanted.sort((a, b) => a.z - b.z);
    // The whole coarsest level is fetched up front (and kept), so turning the
    // globe never shows a placeholder. Visible tiles go first.
    const pinned = this.pinnedEntries().filter((e) => !wantedKeys.has(e.key));
    this.queue = [...wanted, ...pinned].filter(
      (e) => e.status === "loading" && !e.mesh && !this.inFlightKeys.has(e.key),
    );
    for (const entry of this.entries.values()) {
      if (entry.mesh) entry.mesh.visible = wantedKeys.has(entry.key);
    }
    this.pump();
    this.evict(wantedKeys);
  }

  dispose() {
    for (const entry of this.entries.values()) this.release(entry);
    this.entries.clear();
    this.queue = [];
    this.disposed = true;
  }

  private inFlightKeys = new Set<string>();

  private pinnedEntries() {
    const out: Entry[] = [];
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 10; col++) {
        const key = keyOf(MIN_ZOOM, row, col);
        let entry = this.entries.get(key);
        if (!entry) {
          entry = { key, z: MIN_ZOOM, row, col, status: "loading", retryAt: 0, lastUsed: 0 };
          this.entries.set(key, entry);
        }
        if (entry.status === "error" && performance.now() >= entry.retryAt) {
          entry.status = "loading";
        }
        out.push(entry);
      }
    }
    return out;
  }

  private targetZoom(camera: PerspectiveCamera, distance: number, heightPx: number) {
    // Angle covered by one device pixel at the surface point nearest the camera.
    const pixelRad =
      (2 * Math.max(distance - 1, 1e-4) * Math.tan((camera.fov * DEG) / 2)) / heightPx;
    const texelsNeeded = 288 / (TILE_PX * (pixelRad / DEG));
    return Math.min(MAX_ZOOM, Math.round(Math.log2(texelsNeeded)));
  }

  private collect(
    z: number,
    row: number,
    col: number,
    maxZoom: number,
    horizon: number,
    wantedKeys: Set<string>,
    wanted: Entry[],
  ) {
    const key = keyOf(z, row, col);
    let bounds = this.bounds.get(key);
    if (!bounds) {
      bounds = tileBounds(z, row, col);
      this.bounds.set(key, bounds);
    }
    if (!this.frustum.intersectsSphere(bounds.sphere)) return;
    const angle = Math.acos(Math.min(1, this.camDir.dot(bounds.center)));
    if (angle > horizon + bounds.angularRadius) return;

    wantedKeys.add(key);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { key, z, row, col, status: "loading", retryAt: 0, lastUsed: 0 };
      this.entries.set(key, entry);
    }
    entry.lastUsed = performance.now();
    if (entry.status === "error" && performance.now() >= entry.retryAt) {
      entry.status = "loading";
    }
    wanted.push(entry);

    if (z < maxZoom) {
      for (let dr = 0; dr < 2; dr++) {
        for (let dc = 0; dc < 2; dc++) {
          this.collect(z + 1, row * 2 + dr, col * 2 + dc, maxZoom, horizon, wantedKeys, wanted);
        }
      }
    }
  }

  private pump() {
    while (this.inFlight < MAX_IN_FLIGHT && this.queue.length > 0) {
      const entry = this.queue.shift()!;
      if (entry.status !== "loading" || this.inFlightKeys.has(entry.key)) continue;
      this.start(entry);
    }
  }

  private start(entry: Entry) {
    this.inFlight++;
    this.inFlightKeys.add(entry.key);
    const url = `/tiles/${LAYER}/${entry.z}/${entry.row}/${entry.col}`;
    const done = () => {
      this.inFlight--;
      this.inFlightKeys.delete(entry.key);
      this.dirty = true;
    };
    this.loader.load(
      url,
      (texture) => {
        done();
        // Dropped while loading (unmounted or evicted).
        if (this.disposed || this.entries.get(entry.key) !== entry) {
          texture.dispose();
          return;
        }
        this.show(entry, texture);
      },
      undefined,
      () => {
        done();
        entry.status = "error";
        entry.retryAt = performance.now() + RETRY_MS;
        setTimeout(() => (this.dirty = true), RETRY_MS);
      },
    );
  }

  private show(entry: Entry, texture: Texture) {
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = this.anisotropy;
    const mesh = new Mesh(
      tileGeometry(entry.z, entry.row, entry.col),
      new MeshStandardMaterial({ map: texture }),
    );
    mesh.visible = false; // the next update() decides
    entry.mesh = mesh;
    entry.status = "ready";
    this.group.add(mesh);
  }

  private release(entry: Entry) {
    const mesh = entry.mesh;
    if (!mesh) return;
    this.group.remove(mesh);
    mesh.geometry.dispose();
    const material = mesh.material as MeshStandardMaterial;
    material.map?.dispose();
    material.dispose();
    entry.mesh = undefined;
  }

  private evict(wantedKeys: Set<string>) {
    const cached = [...this.entries.values()].filter((e) => e.mesh);
    if (cached.length <= MAX_CACHED) return;
    cached
      .filter((e) => !wantedKeys.has(e.key) && e.z > MIN_ZOOM)
      .sort((a, b) => a.lastUsed - b.lastUsed)
      .slice(0, cached.length - MAX_CACHED)
      .forEach((e) => {
        this.release(e);
        this.entries.delete(e.key);
      });
  }
}
