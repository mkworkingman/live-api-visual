// Client-side state for the satellites layer. The server sends orbital elements; positions
// are computed here with SGP4, in small time slices so a frame never stalls.

import { gstime, json2satrec, propagate, type SatRec } from "satellite.js";

export const EARTH_RADIUS_KM = 6371;
const REFRESH_ELEMENTS_MS = 60 * 60 * 1000; // re-ask the server hourly; it refreshes every 3 h
const FRAME_BUDGET_MS = 3; // propagation time per frame

export type Category = "other" | "starlink" | "station" | "navigation";
const CATEGORIES: Category[] = ["other", "starlink", "station", "navigation"];

// [norad, name, intl designator, epoch, n, e, i, raan, argp, M, bstar, ndot, nddot, rev, set, category]
type Row = [number, string, string, string, number, number, number, number, number, number, number, number, number, number, number, number];
type Payload = { fetched_at: number; sats: Row[] };

export type SatSummary = { count: number; loaded: boolean; error: string | null; fetchedAtMs: number | null };

const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}

class SatelliteStore {
  count = 0;
  satrecs: SatRec[] = [];
  names: string[] = [];
  norad: number[] = [];
  designator: string[] = [];
  meanMotion: number[] = []; // revolutions per day
  inclination: number[] = []; // degrees
  category: Category[] = [];
  // ECI state at time `t` (ms): position in km, velocity in km/s. valid=0 when SGP4 failed.
  pos = new Float64Array(0);
  vel = new Float64Array(0);
  t = new Float64Array(0);
  valid = new Uint8Array(0);
  cursor = 0;
  version = 0; // bumps when a new element set is loaded
  selectedId: number | null = null;
  visible = true;
  summary: SatSummary = { count: 0, loaded: false, error: null, fetchedAtMs: null };

  load(payload: Payload) {
    const rows = payload.sats;
    const n = rows.length;
    this.satrecs = new Array(n);
    this.names = new Array(n);
    this.norad = new Array(n);
    this.designator = new Array(n);
    this.meanMotion = new Array(n);
    this.inclination = new Array(n);
    this.category = new Array(n);
    for (let i = 0; i < n; i++) {
      const r = rows[i];
      this.satrecs[i] = json2satrec({
        OBJECT_NAME: r[1],
        OBJECT_ID: r[2],
        EPOCH: r[3],
        MEAN_MOTION: r[4],
        ECCENTRICITY: r[5],
        INCLINATION: r[6],
        RA_OF_ASC_NODE: r[7],
        ARG_OF_PERICENTER: r[8],
        MEAN_ANOMALY: r[9],
        BSTAR: r[10],
        MEAN_MOTION_DOT: r[11],
        MEAN_MOTION_DDOT: r[12],
        REV_AT_EPOCH: r[13],
        ELEMENT_SET_NO: r[14],
        NORAD_CAT_ID: r[0],
        EPHEMERIS_TYPE: 0,
        CLASSIFICATION_TYPE: "U",
      });
      this.norad[i] = r[0];
      this.names[i] = r[1];
      this.designator[i] = r[2];
      this.meanMotion[i] = r[4];
      this.inclination[i] = r[6];
      this.category[i] = CATEGORIES[r[15]] ?? "other";
    }
    this.count = n;
    this.pos = new Float64Array(n * 3);
    this.vel = new Float64Array(n * 3);
    this.t = new Float64Array(n);
    this.valid = new Uint8Array(n);
    this.cursor = 0;
    this.version++;
    if (this.selectedId !== null && this.indexOf(this.selectedId) < 0) this.selectedId = null;
    this.summary = { count: n, loaded: true, error: null, fetchedAtMs: payload.fetched_at * 1000 };
    emit();
  }

  indexOf(norad: number) {
    return this.norad.indexOf(norad);
  }

  /** Recompute states for a few satellites. Call every frame. Returns true if any changed. */
  step(nowMs: number) {
    const n = this.count;
    if (n === 0) return false;
    const date = new Date(nowMs);
    const start = performance.now();
    let done = 0;
    while (done < n && performance.now() - start < FRAME_BUDGET_MS) {
      for (let k = 0; k < 64 && done < n; k++, done++) {
        const i = this.cursor;
        this.cursor = (this.cursor + 1) % n;
        const s = propagate(this.satrecs[i], date);
        if (s === null) {
          this.valid[i] = 0;
          continue;
        }
        const j = i * 3;
        this.pos[j] = s.position.x;
        this.pos[j + 1] = s.position.y;
        this.pos[j + 2] = s.position.z;
        this.vel[j] = s.velocity.x;
        this.vel[j + 1] = s.velocity.y;
        this.vel[j + 2] = s.velocity.z;
        this.t[i] = nowMs;
        this.valid[i] = 1;
      }
    }
    return true;
  }

  /** One orbit of a satellite as scene points (Earth radii), in the inertial frame. */
  orbitPath(norad: number): [number, number, number][] | null {
    const i = this.indexOf(norad);
    if (i < 0) return null;
    const periodMs = 86400000 / this.meanMotion[i];
    const start = Date.now();
    const out: [number, number, number][] = [];
    const steps = 180;
    for (let k = 0; k <= steps; k++) {
      const s = propagate(this.satrecs[i], new Date(start + (periodMs * k) / steps));
      if (s === null) return null;
      out.push([
        s.position.x / EARTH_RADIUS_KM,
        s.position.z / EARTH_RADIUS_KM,
        -s.position.y / EARTH_RADIUS_KM,
      ]);
    }
    return out;
  }

  gmst(nowMs: number) {
    return gstime(new Date(nowMs));
  }

  select(norad: number | null) {
    if (this.selectedId === norad) return;
    this.selectedId = norad;
    emit();
  }

  setVisible(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    if (!visible) this.select(null);
    emit();
  }

  setError(error: string | null) {
    this.summary = { ...this.summary, error };
    emit();
  }

  async fetchElements() {
    try {
      const r = await fetch("/satellites");
      if (!r.ok) throw new Error(String(r.status));
      this.load(await r.json());
    } catch {
      this.setError("Satellite data not available yet");
      throw new Error("satellites");
    }
  }

  subscribe = (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  };
  getSummary = () => this.summary;
  getVisible = () => this.visible;
  getSelected = () => this.selectedId;
}

export const satStore = new SatelliteStore();
export { REFRESH_ELEMENTS_MS };
