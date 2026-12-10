"use client";

import { Suspense } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls, Stars, useTexture } from "@react-three/drei";
import { SRGBColorSpace } from "three";

function Earth() {
  const map = useTexture("/earth.jpg", (texture) => {
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 8;
  });

  return (
    <mesh>
      <sphereGeometry args={[1, 64, 64]} />
      <meshStandardMaterial map={map} />
    </mesh>
  );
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
      {/* drag to rotate, scroll to zoom */}
      <OrbitControls
        enablePan={false}
        minDistance={1.3}
        maxDistance={6}
        rotateSpeed={0.5}
      />
    </Canvas>
  );
}
