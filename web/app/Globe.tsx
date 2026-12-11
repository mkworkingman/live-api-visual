"use client";

import { Suspense, useEffect, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls, Stars, useTexture } from "@react-three/drei";
import {
  AdditiveBlending,
  BackSide,
  Color,
  MathUtils,
  PerspectiveCamera,
  SRGBColorSpace,
} from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { TileManager } from "./earthTiles";
import Planes from "./Planes";
import Satellites from "./Satellites";
import Ships from "./Ships";

function Earth() {
  const map = useTexture("/earth.jpg", (texture) => {
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 8;
  });

  return (
    <mesh>
      {/* Slightly under radius 1 so its flat facets never poke through the GIBS tiles. */}
      <sphereGeometry args={[0.996, 64, 64]} />
      <meshStandardMaterial map={map} />
    </mesh>
  );
}

const GLOW_COLOR = "#4aa3ff";

// Outer halo: brightness depends on how close the view ray passes to the globe,
// so it hugs the limb at any zoom level.
const haloMaterial = {
  transparent: true,
  depthWrite: false,
  toneMapped: false,
  side: BackSide,
  blending: AdditiveBlending,
  uniforms: { uColor: { value: new Color(GLOW_COLOR) }, uOuter: { value: 1.35 } },
  vertexShader: /* glsl */ `
    varying vec3 vWorld;
    void main() {
      vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 uColor;
    uniform float uOuter;
    varying vec3 vWorld;
    void main() {
      vec3 dir = normalize(vWorld - cameraPosition);
      float h = length(cross(dir, cameraPosition));
      float t = clamp((h - 1.0) / (uOuter - 1.0), 0.0, 1.0);
      float glow = pow(1.0 - t, 3.0);
      gl_FragColor = vec4(uColor * glow, glow);
    }
  `,
};

// Thin inner rim so the edge of the planet itself is lit, like atmosphere seen from space.
const rimMaterial = {
  transparent: true,
  depthWrite: false,
  toneMapped: false,
  blending: AdditiveBlending,
  uniforms: { uColor: { value: new Color(GLOW_COLOR) } },
  vertexShader: /* glsl */ `
    varying vec3 vNormal;
    varying vec3 vView;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vNormal = normalize(normalMatrix * normal);
      vView = normalize(-mv.xyz);
      gl_Position = projectionMatrix * mv;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 uColor;
    varying vec3 vNormal;
    varying vec3 vView;
    void main() {
      float rim = pow(1.0 - max(dot(normalize(vNormal), normalize(vView)), 0.0), 3.0);
      gl_FragColor = vec4(uColor * rim * 0.7, rim);
    }
  `,
};

function Atmosphere() {
  return (
    <>
      <mesh>
        <sphereGeometry args={[1.35, 64, 64]} />
        <shaderMaterial args={[haloMaterial]} />
      </mesh>
      <mesh>
        <sphereGeometry args={[1.012, 64, 64]} />
        <shaderMaterial args={[rimMaterial]} />
      </mesh>
    </>
  );
}

// Sharper imagery tiles from NASA GIBS, drawn over the base texture as you zoom in.
function EarthTiles() {
  const [tiles] = useState(() => new TileManager());
  const gl = useThree((state) => state.gl);

  useEffect(() => {
    tiles.setAnisotropy(gl.capabilities.getMaxAnisotropy());
    return () => tiles.dispose();
  }, [tiles, gl]);

  useFrame(({ camera, size, viewport }) => {
    tiles.update(
      camera as PerspectiveCamera,
      size.height * viewport.dpr,
      performance.now(),
    );
  });

  return <primitive object={tiles.group} />;
}

// Close to the surface the camera needs a nearer clip plane and slower rotation.
function ZoomAdaptive() {
  useFrame(({ camera, controls }) => {
    const height = camera.position.length() - 1;
    const near = MathUtils.clamp(height * 0.3, 0.003, 0.1);
    if (camera.near !== near) {
      camera.near = near;
      camera.updateProjectionMatrix();
    }
    if (controls) {
      (controls as unknown as OrbitControlsImpl).rotateSpeed = MathUtils.clamp(
        height / 4,
        0.03,
        0.5,
      );
    }
  });
  return null;
}

export default function Globe() {
  return (
    <Canvas camera={{ position: [0, 0, 3], fov: 45 }}>
      <ambientLight intensity={1.2} />
      <directionalLight position={[5, 3, 5]} intensity={1.5} />
      <Stars radius={100} depth={50} count={3000} factor={4} fade />
      <Suspense fallback={null}>
        <Earth />
      </Suspense>
      <EarthTiles />
      <Ships />
      <Satellites />
      <Planes />
      <Atmosphere />
      <ZoomAdaptive />
      {/* drag to rotate, scroll to zoom */}
      <OrbitControls
        makeDefault
        enablePan={false}
        minDistance={1.03}
        maxDistance={10}
        rotateSpeed={0.5}
      />
    </Canvas>
  );
}
