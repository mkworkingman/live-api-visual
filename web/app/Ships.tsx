"use client";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  InstancedMesh,
  Matrix4,
  Vector3,
} from "three";
import { extrapolate, planeStore, toVector } from "./planes/store";
import { satStore } from "./satellites/store";
import { shipCategory, shipStore, type Ship } from "./ships/store";

const MAX_SHIPS = 120000;
const RAD = Math.PI / 180;
const SURFACE_RADIUS = 1.002; // just above the imagery tiles (up to 1.0005)
const TARGET_PIXELS = 10;
const PICK_PIXELS = 12;
const NEAR_POLL_MS = 8000;
const NEAR_MAX_DISTANCE = 1.3; // camera distance from the center below which the area in view is loaded in full
const REFRESH_MS = 1000; // ships are slow, so positions only need updating about once a second

const COLORS = {
  cargo: new Color("#4ade80"),
  tanker: new Color("#ff6b6b"),
  passenger: new Color("#d28bff"),
  fishing: new Color("#ffd23f"),
  other: new Color("#f1f5f9"),
};
const SELECTED = new Color("#ffffff");

// Top-down ship: a pointed bow, straight sides and a flat stern, with a darker deckhouse
// near the stern. Pointing along +Y, lying in the XY plane. The vertex colours multiply with
// the per-ship colour, so the deckhouse is the same hue but darker.
function shipGeometry() {
  const pos: number[] = [];
  const col: number[] = [];
  const tri = (pts: number[][], shade: number, z: number) => {
    for (const [x, y] of pts) {
      pos.push(x, y, z);
      col.push(shade, shade, shade);
    }
  };
  // Hull: bow (0, 1), shoulders (±0.42, 0.45), stern corners (±0.42, -0.95).
  tri([[0, 1], [-0.42, 0.45], [0.42, 0.45]], 1, 0);
  tri([[-0.42, 0.45], [-0.42, -0.95], [0.42, -0.95]], 1, 0);
  tri([[-0.42, 0.45], [0.42, -0.95], [0.42, 0.45]], 1, 0);
  // Deckhouse, a little above the hull.
  tri([[-0.26, -0.35], [-0.26, -0.8], [0.26, -0.8]], 0.45, 0.001);
  tri([[-0.26, -0.35], [0.26, -0.8], [0.26, -0.35]], 0.45, 0.001);
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new Float32BufferAttribute(col, 3));
  return g;
}

function shipColor(s: Ship) {
  return COLORS[shipCategory(s.typeCode)];
}

function ShipMarkers() {
  const mesh = useRef<InstancedMesh>(null);
  const geometry = useMemo(() => shipGeometry(), []);
  const gl = useThree((s) => s.gl);
  const get = useThree((s) => s.get);
  const last = useRef({ version: -1, selected: null as string | null, base: 0, at: 0 });
  const pt = useMemo(() => ({ lat: 0, lon: 0 }), []);
  const m = useMemo(() => new Matrix4(), []);

  useEffect(() => {
    const es = new EventSource("/ships/stream");
    es.onopen = () => shipStore.setConnected(true);
    es.onerror = () => shipStore.setConnected(false, "Reconnecting…");
    es.addEventListener("ships", (e) => {
      shipStore.apply(JSON.parse((e as MessageEvent<string>).data));
    });
    return () => es.close();
  }, []);

  // Zoomed in: also load every ship in a ~10 degree box around where the camera looks.
  useEffect(() => {
    let busy = false;
    const poll = async () => {
      const { camera } = get();
      const d = camera.position.length();
      const close = d <= NEAR_MAX_DISTANCE;
      shipStore.setDetailed(close && shipStore.visible);
      if (busy || document.hidden || !shipStore.visible || !close) return;
      busy = true;
      try {
        const p = camera.position;
        const lat = Math.asin(p.y / d) / RAD;
        const lon = Math.atan2(-p.z, p.x) / RAD;
        const r = await fetch(`/ships/near?lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}`);
        if (r.ok) shipStore.apply(await r.json());
      } catch {
        // The world sample keeps working without the local detail.
      } finally {
        busy = false;
      }
    };
    poll();
    const timer = setInterval(poll, NEAR_POLL_MS);
    return () => clearInterval(timer);
  }, [get]);

  useFrame(({ camera }) => {
    const im = mesh.current;
    if (!im) return;
    im.visible = shipStore.visible;
    if (!shipStore.visible) return;
    const list = shipStore.list;
    const n = Math.min(list.length, MAX_SHIPS);
    im.count = n;
    const height = Math.max(camera.position.length() - 1, 0.0005);
    const fovScale = Math.tan(((camera as { fov?: number }).fov ?? 45) * RAD * 0.5);
    const base = (TARGET_PIXELS * 2 * height * fovScale) / (gl.domElement.clientHeight * 2);

    const now = performance.now();
    const selected = shipStore.selectedId;
    const l = last.current;
    const changed = l.version !== shipStore.version || l.selected !== selected;
    if (!changed && Math.abs(base / l.base - 1) < 0.02 && now - l.at < REFRESH_MS) return;
    last.current = { version: shipStore.version, selected, base, at: now };
    const clock = shipStore.now();

    for (let i = 0; i < n; i++) {
      const p = list[i];
      extrapolate(p, clock, pt);
      const lat = pt.lat * RAD;
      const lon = pt.lon * RAD;
      const sl = Math.sin(lat);
      const cl = Math.cos(lat);
      const sL = Math.sin(lon);
      const cL = Math.cos(lon);
      // Local frame on the sphere (east is toward -z, see earthTiles.ts).
      const ux = cl * cL;
      const uy = sl;
      const uz = -cl * sL;
      const h = p.heading * RAD;
      const ch = Math.cos(h);
      const sh = Math.sin(h);
      const yx = -sl * cL * ch - sL * sh;
      const yy = cl * ch;
      const yz = sl * sL * ch - cL * sh;
      const xx = yy * uz - yz * uy;
      const xy = yz * ux - yx * uz;
      const xz = yx * uy - yy * ux;
      const s = p.id === selected ? base * 2.2 : base;
      const r = SURFACE_RADIUS;
      m.set(
        xx * s, yx * s, ux * s, ux * r,
        xy * s, yy * s, uy * s, uy * r,
        xz * s, yz * s, uz * s, uz * r,
        0, 0, 0, 1,
      );
      im.setMatrixAt(i, m);
      if (changed) im.setColorAt(i, p.id === selected ? SELECTED : shipColor(p));
    }
    im.instanceMatrix.needsUpdate = true;
    if (changed && im.instanceColor) im.instanceColor.needsUpdate = true;
  });

  // Click: nearest ship to the pointer in screen space (same approach as the planes).
  useEffect(() => {
    const el = gl.domElement;
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY });
    const onUp = (e: PointerEvent) => {
      if (!shipStore.visible || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      down = null;
      const { camera } = get();
      const rect = el.getBoundingClientRect();
      const cam = camera.position;
      const clock = shipStore.now();
      const v = new Vector3();
      const p3: [number, number, number] = [0, 0, 0];
      const pt2 = { lat: 0, lon: 0 };
      let best: string | null = null;
      let bestDist = PICK_PIXELS;
      for (const s of shipStore.list) {
        extrapolate(s, clock, pt2);
        toVector(pt2.lat, pt2.lon, SURFACE_RADIUS, p3);
        if (p3[0] * cam.x + p3[1] * cam.y + p3[2] * cam.z < 1) continue; // behind the globe
        v.set(p3[0], p3[1], p3[2]).project(camera);
        const dist = Math.hypot(
          ((v.x + 1) / 2) * rect.width + rect.left - e.clientX,
          ((1 - v.y) / 2) * rect.height + rect.top - e.clientY,
        );
        if (dist < bestDist) {
          bestDist = dist;
          best = s.id;
        }
      }
      shipStore.select(best);
      if (best) {
        planeStore.select(null); // one selection at a time across layers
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
      args={[geometry, undefined, MAX_SHIPS]}
      frustumCulled={false}
      renderOrder={1}
    >
      <meshBasicMaterial vertexColors side={DoubleSide} toneMapped={false} />
    </instancedMesh>
  );
}

export default function Ships() {
  return <ShipMarkers />;
}
