"use client";

import { Suspense, useEffect, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls, Stars, useTexture } from "@react-three/drei";
import { MathUtils, PerspectiveCamera, SRGBColorSpace } from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { TileManager } from "./earthTiles";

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
      <ZoomAdaptive />
      {/* drag to rotate, scroll to zoom */}
      <OrbitControls
        makeDefault
        enablePan={false}
        minDistance={1.03}
        maxDistance={6}
        rotateSpeed={0.5}
      />
    </Canvas>
  );
}
