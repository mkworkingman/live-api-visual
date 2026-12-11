"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { planeStore, type Plane } from "./planes/store";
import { satStore } from "./satellites/store";
import { shipCategory, shipStore, type Ship } from "./ships/store";

const M_TO_FT = 3.28084;
const MS_TO_KT = 1.94384;

function useStore<T>(get: () => T, fallback: T) {
  return useSyncExternalStore(planeStore.subscribe, get, () => fallback);
}

function useShipStore<T>(get: () => T, fallback: T) {
  return useSyncExternalStore(shipStore.subscribe, get, () => fallback);
}

function useSatStore<T>(get: () => T, fallback: T) {
  return useSyncExternalStore(satStore.subscribe, get, () => fallback);
}

function Switch({ label, on, onToggle }: { label: string; on: boolean; onToggle: () => void }) {
  return (
    <label className="flex cursor-pointer select-none items-center justify-between gap-3 rounded-md bg-black/60 px-3 py-1.5 text-xs text-white/80 backdrop-blur">
      {label}
      <button
        type="button"
        role="switch"
        aria-checked={on}
        onClick={onToggle}
        className={`relative h-5 w-9 rounded-full transition-colors ${on ? "bg-emerald-500" : "bg-white/25"}`}
      >
        <span
          className={`absolute left-0.5 top-0.5 size-4 rounded-full bg-white transition-transform ${on ? "translate-x-4" : ""}`}
        />
      </button>
    </label>
  );
}

const KT = 1.94384;
const CATEGORY_LABEL = {
  cargo: "Cargo ship",
  tanker: "Tanker",
  passenger: "Passenger ship",
  fishing: "Fishing vessel",
  other: "Vessel",
};

const SAT_KIND = {
  other: "Satellite",
  starlink: "Starlink satellite",
  navigation: "Navigation satellite",
  station: "Space station",
};

function SelectedSatellite({ id }: { id: number }) {
  const [info, setInfo] = useState<{
    name: string;
    kind: string;
    designator: string;
    altitudeKm: number;
    speedKms: number;
    inclination: number;
    periodMin: number;
  } | null>(null);

  useEffect(() => {
    const read = () => {
      const i = satStore.indexOf(id);
      if (i < 0 || !satStore.valid[i]) return setInfo(null);
      const j = i * 3;
      const r = Math.hypot(satStore.pos[j], satStore.pos[j + 1], satStore.pos[j + 2]);
      setInfo({
        name: satStore.names[i],
        kind: SAT_KIND[satStore.category[i]],
        designator: satStore.designator[i],
        altitudeKm: r - 6371,
        speedKms: Math.hypot(satStore.vel[j], satStore.vel[j + 1], satStore.vel[j + 2]),
        inclination: satStore.inclination[i],
        periodMin: 1440 / satStore.meanMotion[i],
      });
    };
    read();
    const t = setInterval(read, 1000);
    return () => clearInterval(t);
  }, [id]);

  if (!info) return null;
  return (
    <div className="pointer-events-auto absolute left-3 top-36 w-64 rounded-lg bg-black/70 p-3 text-sm text-white backdrop-blur">
      <div className="mb-2 flex items-baseline justify-between">
        <span className="text-lg font-semibold">{info.name}</span>
        <button
          onClick={() => satStore.select(null)}
          className="text-white/50 hover:text-white"
          aria-label="Close"
        >
          ✕
        </button>
      </div>
      <div className="mb-2 text-white/80">{info.kind}</div>
      <dl className="space-y-0.5">
        <Row label="Altitude" value={`${Math.round(info.altitudeKm).toLocaleString("en")} km`} />
        <Row label="Speed" value={`${info.speedKms.toFixed(2)} km/s`} />
        <Row label="Orbit time" value={`${info.periodMin.toFixed(1)} min`} />
        <Row label="Inclination" value={`${info.inclination.toFixed(1)}°`} />
        <Row label="NORAD ID" value={String(id)} />
        <Row label="Launch ID" value={info.designator} />
      </dl>
    </div>
  );
}

function SelectedShip({ id }: { id: string }) {
  const [ship, setShip] = useState<Ship | null>(null);
  useEffect(() => {
    const read = () => setShip(shipStore.ships.get(id) ?? null);
    read();
    const t = setInterval(read, 1000);
    return () => clearInterval(t);
  }, [id]);
  if (!ship) return null;
  return (
    <div className="pointer-events-auto absolute left-3 top-36 w-64 rounded-lg bg-black/70 p-3 text-sm text-white backdrop-blur">
      <div className="mb-2 flex items-baseline justify-between">
        <span className="text-lg font-semibold">{ship.name || `MMSI ${ship.id}`}</span>
        <button
          onClick={() => shipStore.select(null)}
          className="text-white/50 hover:text-white"
          aria-label="Close"
        >
          ✕
        </button>
      </div>
      <div className="mb-2 text-white/80">
        {CATEGORY_LABEL[shipCategory(ship.typeCode)]}
        {ship.destination && <div className="text-xs text-white/50">Destination: {ship.destination}</div>}
      </div>
      <dl className="space-y-0.5">
        <Row label="Speed" value={`${(ship.speed * KT).toFixed(1)} kt`} />
        <Row label="Heading" value={`${ship.heading}°`} />
        <Row label="MMSI" value={ship.id} />
      </dl>
    </div>
  );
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
    <div className="pointer-events-auto absolute left-3 top-36 w-64 rounded-lg bg-black/70 p-3 text-sm text-white backdrop-blur">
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
  const visible = useStore(planeStore.getVisible, true);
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

  const shipSummary = useShipStore(shipStore.getSummary, shipStore.summary);
  const shipsVisible = useShipStore(shipStore.getVisible, true);
  const shipSelected = useShipStore(shipStore.getSelected, null);
  const satSummary = useSatStore(satStore.getSummary, satStore.summary);
  const satsVisible = useSatStore(satStore.getVisible, true);
  const satSelected = useSatStore(satStore.getSelected, null);
  const satStatus =
    satSummary.loaded && now && satSummary.fetchedAtMs
      ? `${satSummary.count.toLocaleString("en")} satellites · orbit data ${age(now - satSummary.fetchedAtMs)} old`
      : (satSummary.error ?? "Loading orbits…");
  const shipStatus =
    shipSummary.count > 0
      ? `${shipSummary.count.toLocaleString("en")} ships · ${shipSummary.detailed ? "full detail in view" : "world sample, zoom in for all"}`
      : (shipSummary.error ?? "Connecting…");

  return (
    <>
      <div className="absolute right-3 top-3 flex w-44 flex-col gap-1.5">
        <Switch label="Show planes" on={visible} onToggle={() => planeStore.setVisible(!visible)} />
        <Switch label="Show ships" on={shipsVisible} onToggle={() => shipStore.setVisible(!shipsVisible)} />
        <Switch label="Show satellites" on={satsVisible} onToggle={() => satStore.setVisible(!satsVisible)} />
      </div>
      <div className="pointer-events-none absolute left-3 top-3 flex flex-col gap-1.5 text-xs text-white/80">
        <div className="rounded-md bg-black/60 px-3 py-1.5 backdrop-blur">
          <span
            className={`mr-2 inline-block size-2 rounded-full ${summary.connected ? "bg-emerald-400" : "bg-amber-400"}`}
          />
          {status}
          {summary.error && summary.count > 0 && (
            <span className="ml-2 text-amber-300">{summary.error}</span>
          )}
        </div>
        <div className="rounded-md bg-black/60 px-3 py-1.5 backdrop-blur">
          <span
            className={`mr-2 inline-block size-2 rounded-full ${shipSummary.connected && !shipSummary.error ? "bg-emerald-400" : "bg-amber-400"}`}
          />
          {shipStatus}
          {shipSummary.error && shipSummary.count > 0 && (
            <span className="ml-2 text-amber-300">{shipSummary.error}</span>
          )}
        </div>
        <div className="rounded-md bg-black/60 px-3 py-1.5 backdrop-blur">
          <span
            className={`mr-2 inline-block size-2 rounded-full ${satSummary.loaded ? "bg-emerald-400" : "bg-amber-400"}`}
          />
          {satStatus}
        </div>
      </div>
      {selected && <SelectedPlane id={selected} />}
      {shipSelected && <SelectedShip id={shipSelected} />}
      {satSelected !== null && <SelectedSatellite id={satSelected} />}
    </>
  );
}
