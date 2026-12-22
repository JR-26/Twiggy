'use client';

import { Suspense, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { ContactShadows, Environment, Float, Lightformer, Sparkles } from '@react-three/drei';
import * as THREE from 'three';
import { BiryaniBowl, ChaiCup, Chili, DeliveryBox, Dosa, GenieOrb, GulabJamun, Idli, Samosa } from './models';

function Rig() {
  useFrame((state, dt) => {
    const { camera, pointer } = state;
    camera.position.x = THREE.MathUtils.damp(camera.position.x, pointer.x * 1.6, 2.5, dt);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, 0.6 + pointer.y * 0.9, 2.5, dt);
    camera.lookAt(state.viewport.width > 9 ? state.viewport.width * 0.08 : 0, 0, 0);
  });
  return null;
}

function Carousel() {
  const g = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    if (g.current) g.current.rotation.y += dt * 0.12;
  });
  const items = [BiryaniBowl, Dosa, GulabJamun, Chili, Samosa, ChaiCup, Idli, DeliveryBox];
  return (
    <group ref={g}>
      {items.map((Item, i) => {
        const a = (i / items.length) * Math.PI * 2;
        const r = 4.1;
        return (
          <Float key={i} speed={1.2 + (i % 3) * 0.4} rotationIntensity={1.1} floatIntensity={1.4}>
            <Item position={[Math.cos(a) * r, Math.sin(i * 1.7) * 0.9, Math.sin(a) * r]} rotation={[0.3, a, 0.15]} scale={0.62} />
          </Float>
        );
      })}
    </group>
  );
}

function Stage({ children }: { children: React.ReactNode }) {
  const { viewport } = useThree();
  const g = useRef<THREE.Group>(null);
  const x = viewport.width > 9 ? viewport.width * 0.2 : 0;
  useFrame((_, dt) => {
    if (g.current) g.current.position.x = THREE.MathUtils.damp(g.current.position.x, x, 3, dt);
  });
  return <group ref={g}>{children}</group>;
}

export default function FoodScene() {
  return (
    <Canvas camera={{ position: [0, 0.6, 9.5], fov: 42 }} dpr={[1, 1.75]} gl={{ antialias: true, alpha: true }}>
      <Suspense fallback={null}>
        <ambientLight intensity={0.9} />
        <directionalLight position={[5, 6, 4]} intensity={2} color="#fff0d2" />
        <pointLight position={[-5, -2, 3]} intensity={30} color="#d94b6a" />
        <pointLight position={[4, 3, -4]} intensity={25} color="#12a3b4" />
        <Environment resolution={256}>
          <Lightformer form="ring" intensity={3} color="#ffd27a" position={[0, 4, -6]} scale={6} />
          <Lightformer intensity={2} color="#f08cae" position={[-6, 1, 0]} rotation-y={Math.PI / 2} scale={[8, 2, 1]} />
          <Lightformer intensity={1.5} color="#ffe9b8" position={[6, 1, 0]} rotation-y={-Math.PI / 2} scale={[8, 2, 1]} />
        </Environment>
        <Stage>
          <GenieOrb scale={1.05} />
          <Carousel />
        </Stage>
        <Sparkles count={90} scale={[14, 7, 10]} size={4} speed={0.35} color="#e8a317" />
        <ContactShadows position={[0, -2.6, 0]} opacity={0.35} scale={16} blur={2.6} far={5} color="#7a1f2b" />
        <Rig />
      </Suspense>
    </Canvas>
  );
}
