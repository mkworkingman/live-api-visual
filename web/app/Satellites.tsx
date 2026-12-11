"use client";

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Line } from "@react-three/drei";
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Points,
  ShaderMaterial,
  Vector3,
} from "three";
import { planeStore } from "./planes/store";
import { shipStore } from "./ships/store";
import { EARTH_RADIUS_KM, REFRESH_ELEMENTS_MS, satStore, type Category } from "./satellites/store";

const MAX_SATS = 40000;
const PICK_PIXELS = 12;
const RETRY_MS = 30 * 1000;

const STYLE: Record<Category, { color: string; size: number }> = {
  other: { color: "#d6c4ff", size: 2.4 },
  starlink: { color: "#8c9bff", size: 1.8 },
  navigation: { color: "#ff9ff3", size: 3.4 },
  station: { color: "#ffffff", size: 8 },
};
const SELECTED_SIZE = 10;

const material = {
  transparent: true,
  depthWrite: false,
  toneMapped: false,
  uniforms: { uScale: { value: 1 } },
  vertexShader: /* glsl */ `
    attribute vec3 color;
    attribute float size;
    uniform float uScale;
    varying vec3 vColor;
    void main() {
      vColor = color;
      gl_PointSize = size * uScale;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    varying vec3 vColor;
    void main() {
      float d = length(gl_PointCoord - 0.5);
      if (d > 0.5) discard;
      gl_FragColor = vec4(vColor, smoothstep(0.5, 0.25, d));
    }
  `,
};

/** ECI state (km) at `nowMs` to scene coordinates (Earth radii): rotate by GMST, then
 *  map ECEF to the globe's axes (lon 0 on +x, north +y, east -z). */
function toScene(
  i: number,
  nowMs: number,
  cos: number,
  sin: number,
  out: Float32Array | number[],
  o: number,
) {
  const p = satStore.pos;
  const v = satStore.vel;
  const dt = (nowMs - satStore.t[i]) / 1000;
  const j = i * 3;
  const x = p[j] + v[j] * dt;
  const y = p[j + 1] + v[j + 1] * dt;
  const z = p[j + 2] + v[j + 2] * dt;
  out[o] = (x * cos + y * sin) / EARTH_RADIUS_KM;
  out[o + 1] = z / EARTH_RADIUS_KM;
  out[o + 2] = -(-x * sin + y * cos) / EARTH_RADIUS_KM;
}

function SatellitePoints() {
  const points = useRef<Points>(null);
  const gl = useThree((s) => s.gl);
  const get = useThree((s) => s.get);
  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(MAX_SATS * 3), 3));
    g.setAttribute("color", new BufferAttribute(new Float32Array(MAX_SATS * 3), 3));
    g.setAttribute("size", new BufferAttribute(new Float32Array(MAX_SATS), 1));
    g.setDrawRange(0, 0);
    return g;
  }, []);
  const styled = useRef({ version: -1, selected: null as number | null });
  const c = useMemo(() => new Color(), []);

  // Orbital elements: load once, then refresh hourly. Retry quickly if the server isn't ready.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const run = () =>
      satStore
        .fetchElements()
        .then(() => !stopped && (timer = setTimeout(run, REFRESH_ELEMENTS_MS)))
        .catch(() => !stopped && (timer = setTimeout(run, RETRY_MS)));
    run();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  useFrame(() => {
    const pts = points.current;
    if (!pts) return;
    pts.visible = satStore.visible;
    const n = Math.min(satStore.count, MAX_SATS);
    if (!satStore.visible || n === 0) return;
    const now = Date.now();
    satStore.step(now);
    const theta = satStore.gmst(now);
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);

    const pos = geometry.getAttribute("position") as BufferAttribute;
    const arr = pos.array as Float32Array;
    for (let i = 0; i < n; i++) {
      if (satStore.valid[i]) toScene(i, now, cos, sin, arr, i * 3);
      else arr[i * 3] = arr[i * 3 + 1] = arr[i * 3 + 2] = 0; // inside the Earth, hidden
    }
    pos.needsUpdate = true;
    geometry.setDrawRange(0, n);

    const selected = satStore.selectedId;
    if (styled.current.version !== satStore.version || styled.current.selected !== selected) {
      const col = geometry.getAttribute("color") as BufferAttribute;
      const size = geometry.getAttribute("size") as BufferAttribute;
      for (let i = 0; i < n; i++) {
        const isSel = satStore.norad[i] === selected;
        const style = STYLE[satStore.category[i]];
        c.set(isSel ? "#ffe66d" : style.color);
        col.setXYZ(i, c.r, c.g, c.b);
        size.setX(i, isSel ? SELECTED_SIZE : style.size);
      }
      col.needsUpdate = true;
      size.needsUpdate = true;
      styled.current = { version: satStore.version, selected };
    }
    (pts.material as ShaderMaterial).uniforms.uScale.value = gl.getPixelRatio();
  });

  // Click: nearest visible satellite to the pointer, in screen space.
  useEffect(() => {
    const el = gl.domElement;
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY });
    const onUp = (e: PointerEvent) => {
      if (!satStore.visible || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      down = null;
      const { camera } = get();
      const rect = el.getBoundingClientRect();
      const cam = camera.position;
      const now = Date.now();
      const theta = satStore.gmst(now);
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      const p = [0, 0, 0];
      const v = new Vector3();
      let best = -1;
      let bestDist = PICK_PIXELS;
      for (let i = 0; i < satStore.count; i++) {
        if (!satStore.valid[i]) continue;
        toScene(i, now, cos, sin, p, 0);
        // Hidden if the Earth (unit sphere) is between the camera and the satellite.
        const dx = p[0] - cam.x;
        const dy = p[1] - cam.y;
        const dz = p[2] - cam.z;
        const len2 = dx * dx + dy * dy + dz * dz;
        const t = -(cam.x * dx + cam.y * dy + cam.z * dz) / len2;
        if (t > 0 && t < 1) {
          const qx = cam.x + t * dx;
          const qy = cam.y + t * dy;
          const qz = cam.z + t * dz;
          if (qx * qx + qy * qy + qz * qz < 1) continue;
        }
        v.set(p[0], p[1], p[2]).project(camera);
        if (v.z > 1) continue;
        const dist = Math.hypot(
          ((v.x + 1) / 2) * rect.width + rect.left - e.clientX,
          ((1 - v.y) / 2) * rect.height + rect.top - e.clientY,
        );
        if (dist < bestDist) {
          bestDist = dist;
          best = i;
        }
      }
      satStore.select(best >= 0 ? satStore.norad[best] : null);
      if (best >= 0) {
        planeStore.select(null); // one selection at a time across layers
        shipStore.select(null);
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
    <points ref={points} geometry={geometry} frustumCulled={false} renderOrder={4}>
      <shaderMaterial args={[material]} />
    </points>
  );
}

// The selected satellite's orbit over one period. It is fixed in space, not on the rotating
// Earth, so it is drawn in the inertial frame and turned against the Earth's rotation.
function OrbitLine() {
  const selected = useSyncExternalStore(satStore.subscribe, satStore.getSelected, () => null);
  const visible = useSyncExternalStore(satStore.subscribe, satStore.getVisible, () => true);
  const group = useRef<Group>(null);

  const points = useMemo(() => (selected === null ? null : satStore.orbitPath(selected)), [selected]);

  useFrame(() => {
    if (group.current) group.current.rotation.y = -satStore.gmst(Date.now());
  });

  if (!visible || !points) return null;
  return (
    <group ref={group}>
      <Line points={points} color="#ffe66d" lineWidth={1} transparent opacity={0.6} renderOrder={3} />
    </group>
  );
}

export default function Satellites() {
  return (
    <>
      <SatellitePoints />
      <OrbitLine />
    </>
  );
}
