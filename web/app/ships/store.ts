// Client-side state for the ships layer. Same idea as planes/store.ts: outside React,
// because the 3D layer reads tens of thousands of ships and the HUD only reads summaries.

const MAX_AGE_MS = 30 * 60 * 1000;

export type Ship = {
  id: string; // MMSI
  name: string;
  lat: number;
  lon: number;
  altitude: 0; // lets planes' extrapolate() be reused
  heading: number;
  speed: number; // m/s
  t: number; // ms since epoch, server clock
  typeCode: number; // AIS ship type
  destination: string;
};

type Row = [string, string, number, number, number, number, number, number, string];
type Message = { now: number; ships: Row[] };

export type ShipSummary = {
  count: number;
  connected: boolean;
  error: string | null;
  detailed: boolean; // true while the area around the camera is loaded in full
};

const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}

/** AIS ship type code to a display category. */
export function shipCategory(code: number): "cargo" | "tanker" | "passenger" | "fishing" | "other" {
  if (code >= 70 && code < 80) return "cargo";
  if (code >= 80 && code < 90) return "tanker";
  if (code >= 60 && code < 70) return "passenger";
  if (code === 30) return "fishing";
  return "other";
}

class ShipStore {
  ships = new Map<string, Ship>();
  list: Ship[] = [];
  version = 0;
  clockOffset = 0;
  selectedId: string | null = null;
  visible = true;
  summary: ShipSummary = { count: 0, connected: false, error: null, detailed: false };

  now() {
    return Date.now() + this.clockOffset;
  }

  apply(msg: Message) {
    this.clockOffset = msg.now * 1000 - Date.now();
    for (const r of msg.ships) {
      const t = r[6] * 1000;
      const old = this.ships.get(r[0]);
      if (old && old.t > t) continue; // keep the fresher position
      this.ships.set(r[0], {
        id: r[0],
        name: r[1] || old?.name || "",
        lat: r[2],
        lon: r[3],
        altitude: 0,
        speed: r[4],
        heading: r[5],
        t,
        // The world sample has no names or types; keep what a closer look found.
        typeCode: r[7] || old?.typeCode || 0,
        destination: r[8] || old?.destination || "",
      });
    }
    const cutoff = this.now() - MAX_AGE_MS;
    for (const [id, s] of this.ships) if (s.t < cutoff) this.ships.delete(id);
    this.list = [...this.ships.values()];
    this.version++;
    if (this.selectedId && !this.ships.has(this.selectedId)) this.select(null);
    this.summary = { ...this.summary, count: this.list.length };
    emit();
  }

  setDetailed(detailed: boolean) {
    if (this.summary.detailed === detailed) return;
    this.summary = { ...this.summary, detailed };
    emit();
  }

  setConnected(connected: boolean, error: string | null = null) {
    this.summary = { ...this.summary, connected, error: error ?? this.summary.error };
    emit();
  }

  select(id: string | null) {
    if (this.selectedId === id) return;
    this.selectedId = id;
    emit();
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
}

export const shipStore = new ShipStore();
