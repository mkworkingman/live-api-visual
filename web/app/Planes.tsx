"use client";

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Line } from "@react-three/drei";
import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  InstancedMesh,
  MathUtils,
  Matrix4,
  Vector3,
} from "three";
import { satStore } from "./satellites/store";
import { shipStore } from "./ships/store";
import {
  EARTH_RADIUS,
  extrapolate,
  planeStore,
  toVector,
  type Airport,
} from "./planes/store";

const MAX_PLANES = 30000;
const RAD = Math.PI / 180;
// Real cruising altitude (11 km) is 0.2% of the globe radius and would vanish under the
// imagery, so altitude is exaggerated for display only.
const BASE_RADIUS = 1.004;
const ALTITUDE_EXAGGERATION = 8;
const NEAR_POLL_MS = 5000;
const NEAR_MAX_DISTANCE = 1.6; // camera distance from the center below which local data is fetched
const TARGET_PIXELS = 9;
const PICK_PIXELS = 16;

const LOW = new Color("#ffb347");
const HIGH = new Color("#6fe3ff");
const SELECTED = new Color("#ffffff");

/** Live data: world snapshots over SSE, plus fresh local data around where the camera looks. */
function usePlaneFeeds() {
  const get = useThree((s) => s.get);

  useEffect(() => {
    const es = new EventSource("/planes/stream");
    es.onopen = () => planeStore.setConnected(true);
    es.onerror = () => planeStore.setConnected(false, "Reconnecting…");
    es.addEventListener("planes", (e) => {
      planeStore.apply(JSON.parse((e as MessageEvent<string>).data), true);
    });
    return () => es.close();
  }, []);

  useEffect(() => {
    let busy = false;
    const poll = async () => {
      const { camera } = get();
      const d = camera.position.length();
      if (busy || document.hidden || !planeStore.visible || d > NEAR_MAX_DISTANCE) return;
      busy = true;
      try {
        const p = camera.position;
        const lat = Math.asin(p.y / d) / RAD;
        const lon = Math.atan2(-p.z, p.x) / RAD;
        const reach = (EARTH_RADIUS * Math.acos(1 / d)) / 1852; // nautical miles to the horizon
        const radius = MathUtils.clamp(reach * 0.8, 40, 250);
        const r = await fetch(
          `/planes/near?lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}&radius_nm=${Math.round(radius)}`,
        );
        if (r.ok) planeStore.apply(await r.json(), false);
      } catch {
        // The world snapshot keeps working without local data.
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(poll, NEAR_POLL_MS);
    return () => clearInterval(timer);
  }, [get]);
}

// A flat dart pointing along +Y, lying in the XY plane (Z is "up" from the surface).
function dartGeometry() {
  const g = new BufferGeometry();
  g.setAttribute(
    "position",
    new Float32BufferAttribute(
      [0, 1, 0, -0.6, -0.7, 0, 0, -0.35, 0, 0, 1, 0, 0, -0.35, 0, 0.6, -0.7, 0],
      3,
    ),
  );
  return g;
}

const _color = new Color();

function altitudeColor(altitude: number, out: Color) {
  return out.copy(LOW).lerp(HIGH, MathUtils.clamp(altitude / 12000, 0, 1));
}

function PlaneMarkers() {
  const mesh = useRef<InstancedMesh>(null);
  const geometry = useMemo(() => dartGeometry(), []);
  const gl = useThree((s) => s.gl);
  const get = useThree((s) => s.get);
  const colored = useRef({ version: -1, selected: null as string | null });
  const pt = useMemo(() => ({ lat: 0, lon: 0 }), []);
  const m = useMemo(() => new Matrix4(), []);

  usePlaneFeeds();

  useFrame(({ camera }) => {
    const im = mesh.current;
    if (!im) return;
    im.visible = planeStore.visible;
    if (!planeStore.visible) return;
    const list = planeStore.list;
    const n = Math.min(list.length, MAX_PLANES);
    im.count = n;
    const height = Math.max(camera.position.length() - 1, 0.0005);
    // Keep the dart a roughly constant size on screen at any zoom level.
    const fovScale = Math.tan(((camera as { fov?: number }).fov ?? 45) * RAD * 0.5);
    const base = (TARGET_PIXELS * 2 * height * fovScale) / (gl.domElement.clientHeight * 1.7);
    const now = planeStore.now();
    const selected = planeStore.selectedId;
    const recolor =
      colored.current.version !== planeStore.version || colored.current.selected !== selected;

    for (let i = 0; i < n; i++) {
      const p = list[i];
      extrapolate(p, now, pt);
      const lat = pt.lat * RAD;
      const lon = pt.lon * RAD;
      const sl = Math.sin(lat);
      const cl = Math.cos(lat);
      const sL = Math.sin(lon);
      const cL = Math.cos(lon);
      // Local frame on the sphere: up, north, east (east is toward -z, see earthTiles.ts).
      const ux = cl * cL;
      const uy = sl;
      const uz = -cl * sL;
      const nx = -sl * cL;
      const ny = cl;
      const nz = sl * sL;
      const ex = -sL;
      const ez = -cL;
      const h = p.heading * RAD;
      const ch = Math.cos(h);
      const sh = Math.sin(h);
      // Y axis: heading direction. Z axis: up. X axis: Y × Z.
      const yx = nx * ch + ex * sh;
      const yy = ny * ch;
      const yz = nz * ch + ez * sh;
      const xx = yy * uz - yz * uy;
      const xy = yz * ux - yx * uz;
      const xz = yx * uy - yy * ux;
      const s = p.id === selected ? base * 2.2 : base;
      const r = BASE_RADIUS + (p.altitude / EARTH_RADIUS) * ALTITUDE_EXAGGERATION;
      m.set(
        xx * s, yx * s, ux * s, ux * r,
        xy * s, yy * s, uy * s, uy * r,
        xz * s, yz * s, uz * s, uz * r,
        0, 0, 0, 1,
      );
      im.setMatrixAt(i, m);
      if (recolor) im.setColorAt(i, p.id === selected ? SELECTED : altitudeColor(p.altitude, _color));
    }
    im.instanceMatrix.needsUpdate = true;
    if (recolor && im.instanceColor) {
      im.instanceColor.needsUpdate = true;
      colored.current = { version: planeStore.version, selected };
    }
  });

  // Click: pick the plane closest to the pointer in screen space. Raycasting 12,000 tiny
  // darts is both slow and fiddly, and this also gives a forgiving hit area.
  useEffect(() => {
    const el = gl.domElement;
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY });
    const onUp = (e: PointerEvent) => {
      if (!planeStore.visible || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      down = null;
      const { camera } = get();
      const rect = el.getBoundingClientRect();
      const cam = camera.position;
      const now = planeStore.now();
      const v = new Vector3();
      const p3: [number, number, number] = [0, 0, 0];
      const pt2 = { lat: 0, lon: 0 };
      let best: string | null = null;
      let bestDist = PICK_PIXELS;
      for (const p of planeStore.list) {
        extrapolate(p, now, pt2);
        const r = BASE_RADIUS + (p.altitude / EARTH_RADIUS) * ALTITUDE_EXAGGERATION;
        toVector(pt2.lat, pt2.lon, r, p3);
        if (p3[0] * cam.x + p3[1] * cam.y + p3[2] * cam.z < 1) continue; // behind the globe
        v.set(p3[0], p3[1], p3[2]).project(camera);
        const dx = ((v.x + 1) / 2) * rect.width + rect.left - e.clientX;
        const dy = ((1 - v.y) / 2) * rect.height + rect.top - e.clientY;
        const dist = Math.hypot(dx, dy);
        if (dist < bestDist) {
          bestDist = dist;
          best = p.id;
        }
      }
      planeStore.select(best);
      if (best) {
        shipStore.select(null); // one selection at a time across layers
        satStore.select(null);
      }
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onUp);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointerup", onUp);
    };
  }, [gl, get]);

  return (
    <instancedMesh
      ref={mesh}
      args={[geometry, undefined, MAX_PLANES]}
      frustumCulled={false}
      renderOrder={2}
    >
      <meshBasicMaterial side={DoubleSide} toneMapped={false} />
    </instancedMesh>
  );
}

function greatCircle(a: Airport, b: Airport, steps = 96): [number, number, number][] {
  const va = new Vector3(...toVector(a.lat, a.lon, 1, [0, 0, 0]));
  const vb = new Vector3(...toVector(b.lat, b.lon, 1, [0, 0, 0]));
  const angle = va.angleTo(vb);
  const sinA = Math.sin(angle);
  const out: [number, number, number][] = [];
  const v = new Vector3();
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (sinA < 1e-6) v.copy(va);
    else v.copy(va).multiplyScalar(Math.sin((1 - t) * angle) / sinA)
      .addScaledVector(vb, Math.sin(t * angle) / sinA);
    // Lift the middle of long routes so the arc reads as a flight path.
    const lift = BASE_RADIUS + 0.04 * Math.sin(Math.PI * t) * Math.min(angle / 1.5, 1);
    out.push([v.x * lift, v.y * lift, v.z * lift]);
  }
  return out;
}

function Airport3D({ airport, color }: { airport: Airport; color: string }) {
  const position = toVector(airport.lat, airport.lon, BASE_RADIUS, [0, 0, 0]);
  return (
    <mesh position={position} renderOrder={3}>
      <sphereGeometry args={[0.006, 12, 12]} />
      <meshBasicMaterial color={color} toneMapped={false} />
    </mesh>
  );
}

// Dashed on purpose: the route is adsb.lol's best guess, not live data.
function RouteArc() {
  const route = useSyncExternalStore(planeStore.subscribe, planeStore.getRoute, () => null);
  const points = useMemo(
    () => (route && typeof route === "object" ? greatCircle(route.origin, route.destination) : null),
    [route],
  );
  const visible = useSyncExternalStore(planeStore.subscribe, planeStore.getVisible, () => true);
  if (!visible || !route || typeof route !== "object" || !points) return null;
  return (
    <>
      <Line
        points={points}
        color="#9fd8ff"
        lineWidth={1.5}
        dashed
        dashSize={0.012}
        gapSize={0.01}
        transparent
        opacity={0.9}
        renderOrder={2}
      />
      <Airport3D airport={route.origin} color="#5dff9a" />
      <Airport3D airport={route.destination} color="#ff7a59" />
    </>
  );
}

export default function Planes() {
  return (
    <>
      <PlaneMarkers />
      <RouteArc />
    </>
  );
}
