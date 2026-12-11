"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { planeStore, type Plane } from "./planes/store";

const M_TO_FT = 3.28084;
const MS_TO_KT = 1.94384;

function useStore<T>(get: () => T, fallback: T) {
  return useSyncExternalStore(planeStore.subscribe, get, () => fallback);
}

function age(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} s`;
  return `${Math.round(s / 60)} min`;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-6">
      <dt className="text-white/50">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function SelectedPlane({ id }: { id: string }) {
  const route = useStore(planeStore.getRoute, null);
  const [plane, setPlane] = useState<Plane | null>(null);

  // The plane object is replaced on each update, so re-read it a few times a second.
  useEffect(() => {
    const read = () => setPlane(planeStore.planes.get(id) ?? null);
    read();
    const t = setInterval(read, 1000);
    return () => clearInterval(t);
  }, [id]);

  if (!plane) return null;
  const climbing = plane.vrate > 1 ? "climbing" : plane.vrate < -1 ? "descending" : "level";
  return (
    <div className="pointer-events-auto absolute left-3 top-14 w-64 rounded-lg bg-black/70 p-3 text-sm text-white backdrop-blur">
      <div className="mb-2 flex items-baseline justify-between">
        <span className="text-lg font-semibold">{plane.callsign || plane.id.toUpperCase()}</span>
        <button
          onClick={() => planeStore.select(null)}
          className="text-white/50 hover:text-white"
          aria-label="Close"
        >
          ✕
        </button>
      </div>
      <div className="mb-2 min-h-5 text-white/80">
        {route === "loading" && "Looking up route…"}
        {route === "unknown" && (
          <span className="text-white/50">Route unknown for this flight</span>
        )}
        {route && typeof route === "object" && (
          <div>
            <span className="text-[#5dff9a]">{route.origin.code}</span>
            {" → "}
            <span className="text-[#ff7a59]">{route.destination.code}</span>
            <div className="text-xs text-white/50">
              {route.origin.city || route.origin.name} to {route.destination.city || route.destination.name}
              {" · estimated route"}
            </div>
          </div>
        )}
      </div>
      <dl className="space-y-0.5">
        <Row label="Altitude" value={`${Math.round(plane.altitude * M_TO_FT).toLocaleString("en")} ft`} />
        <Row label="Speed" value={`${Math.round(plane.speed * MS_TO_KT)} kt`} />
        <Row label="Heading" value={`${plane.heading}°`} />
        <Row label="Vertical" value={climbing} />
        <Row label="ICAO24" value={plane.id} />
      </dl>
    </div>
  );
}

export default function PlanesHud() {
  const summary = useStore(planeStore.getSummary, planeStore.summary);
  const selected = useStore(planeStore.getSelected, null);
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const tick = () => setNow(planeStore.now());
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);

  let status = "Connecting…";
  if (summary.count > 0 && summary.worldUpdatedMs && now) {
    status = `${summary.count.toLocaleString("en")} planes · world data ${age(now - summary.worldUpdatedMs)} old`;
  } else if (summary.error) status = summary.error;

  return (
    <>
      <div className="pointer-events-none absolute left-3 top-3 rounded-md bg-black/60 px-3 py-1.5 text-xs text-white/80 backdrop-blur">
        <span
          className={`mr-2 inline-block size-2 rounded-full ${summary.connected ? "bg-emerald-400" : "bg-amber-400"}`}
        />
        {status}
        {summary.error && summary.count > 0 && (
          <span className="ml-2 text-amber-300">{summary.error}</span>
        )}
      </div>
      {selected && <SelectedPlane id={selected} />}
    </>
  );
}
