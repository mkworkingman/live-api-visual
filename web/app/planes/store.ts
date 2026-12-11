// Client-side state for the planes layer. It lives outside React because there are
// ~12,000 moving objects: the 3D layer reads it every frame, the HUD only reads summaries.

export const EARTH_RADIUS = 6371000; // m
const MAX_AGE_MS = 20 * 60 * 1000; // drop planes we haven't heard from in 20 min
const MAX_EXTRAPOLATE_S = 30 * 60;

export type Plane = {
  id: string;
  callsign: string;
  lat: number; // degrees
  lon: number;
  altitude: number; // m
  heading: number; // degrees clockwise from north
  speed: number; // m/s
  vrate: number; // m/s
  t: number; // time of the position, ms since epoch (server clock)
};

export type Airport = { code: string; name: string; city: string; lat: number; lon: number };
export type Route = {
  origin: Airport;
  destination: Airport;
  stops: Airport[];
  plausible: boolean;
};
export type RouteState = "loading" | "unknown" | Route;

type Row = [string, string, number, number, number, number, number, number, number];
type Message = { source: string; now: number; updated?: number; planes: Row[] };

export type Summary = {
  count: number;
  connected: boolean;
  worldUpdatedMs: number | null; // server time of the last world snapshot
  error: string | null;
};

const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}

class PlaneStore {
  planes = new Map<string, Plane>();
  list: Plane[] = []; // stable between updates, so instance indexes stay valid
  version = 0; // bumps when `list` is rebuilt
  clockOffset = 0; // server time minus client time, ms
  selectedId: string | null = null;
  visible = true;
  route: RouteState | null = null;
  summary: Summary = { count: 0, connected: false, worldUpdatedMs: null, error: null };

  now() {
    return Date.now() + this.clockOffset;
  }

  apply(msg: Message, isWorld: boolean) {
    this.clockOffset = msg.now * 1000 - Date.now();
    for (const r of msg.planes) {
      const t = r[8] * 1000;
      const old = this.planes.get(r[0]);
      if (old && old.t > t) continue; // keep the fresher position
      this.planes.set(r[0], {
        id: r[0],
        callsign: r[1],
        lat: r[2],
        lon: r[3],
        altitude: r[4],
        heading: r[5],
        speed: r[6],
        vrate: r[7],
        t,
      });
    }
    const cutoff = this.now() - MAX_AGE_MS;
    for (const [id, p] of this.planes) if (p.t < cutoff) this.planes.delete(id);
    this.list = [...this.planes.values()];
    this.version++;
    if (this.selectedId && !this.planes.has(this.selectedId)) this.select(null);
    this.summary = {
      ...this.summary,
      count: this.list.length,
      worldUpdatedMs: isWorld ? (msg.updated ?? msg.now) * 1000 : this.summary.worldUpdatedMs,
      error: null,
    };
    emit();
  }

  setConnected(connected: boolean, error: string | null = null) {
    this.summary = { ...this.summary, connected, error };
    emit();
  }

  select(id: string | null) {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.route = null;
    emit();
    const plane = id ? this.planes.get(id) : null;
    if (!plane || !plane.callsign) {
      if (plane) this.route = "unknown";
      emit();
      return;
    }
    this.route = "loading";
    const url = `/planes/route/${encodeURIComponent(plane.callsign)}?lat=${plane.lat}&lon=${plane.lon}`;
    fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (this.selectedId !== id) return;
        this.route = body?.route ?? "unknown";
        emit();
      })
      .catch(() => {
        if (this.selectedId !== id) return;
        this.route = "unknown";
        emit();
      });
  }

  setVisible(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    if (!visible) this.select(null);
    emit();
  }

  subscribe = (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  };
  getSummary = () => this.summary;
  getVisible = () => this.visible;
  getSelected = () => this.selectedId;
  getRoute = () => this.route;
}

export const planeStore = new PlaneStore();

const RAD = Math.PI / 180;

/** Where a plane is now, assuming it keeps its heading and speed since its last report. */
export function extrapolate(
  p: Pick<Plane, "lat" | "lon" | "altitude" | "heading" | "speed" | "t">,
  nowMs: number,
  out: { lat: number; lon: number },
) {
  const dt = Math.min(Math.max((nowMs - p.t) / 1000, 0), MAX_EXTRAPOLATE_S);
  const delta = (p.speed * dt) / (EARTH_RADIUS + p.altitude); // angle travelled, rad
  const h = p.heading * RAD;
  out.lat = p.lat + (delta * Math.cos(h)) / RAD;
  const cosLat = Math.max(Math.cos(p.lat * RAD), 0.05);
  out.lon = p.lon + (delta * Math.sin(h)) / cosLat / RAD;
  if (out.lat > 90) out.lat = 180 - out.lat;
  else if (out.lat < -90) out.lat = -180 - out.lat;
  return out;
}

/** Lat/lon (deg) to a point on a sphere. Same axes as earthTiles.ts: lon 0 on +x, north +y, east -z. */
export function toVector(lat: number, lon: number, radius: number, out: [number, number, number]) {
  const c = Math.cos(lat * RAD);
  out[0] = radius * Math.cos(lon * RAD) * c;
  out[1] = radius * Math.sin(lat * RAD);
  out[2] = -radius * Math.sin(lon * RAD) * c;
  return out;
}
