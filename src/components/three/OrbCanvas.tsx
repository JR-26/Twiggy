'use client';

import { Suspense } from 'react';
import { Canvas } from '@react-three/fiber';
import { Environment, Lightformer, Sparkles } from '@react-three/drei';
import { GenieOrb, type OrbMood } from './models';

export default function OrbCanvas({ mood }: { mood: OrbMood }) {
  return (
    <Canvas camera={{ position: [0, 0, 6], fov: 40 }} dpr={[1, 1.75]} gl={{ alpha: true, antialias: true }}>
      <Suspense fallback={null}>
        <ambientLight intensity={0.4} />
        <directionalLight position={[3, 4, 5]} intensity={1.4} />
        <Environment resolution={128}>
          <Lightformer form="ring" intensity={3} color="#ffd27a" position={[0, 3, -5]} scale={5} />
          <Lightformer intensity={2} color="#f08cae" position={[-5, 0, 0]} rotation-y={Math.PI / 2} scale={[6, 2, 1]} />
        </Environment>
        <GenieOrb mood={mood} />
        <Sparkles count={30} scale={[5, 4, 3]} size={3} speed={mood === 'thinking' ? 1.4 : 0.4} color={mood === 'success' ? '#2e9e5b' : '#e8a317'} />
      </Suspense>
    </Canvas>
  );
}
