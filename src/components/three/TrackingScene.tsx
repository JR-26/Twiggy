'use client';

import { Suspense, useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Float, QuadraticBezierLine, Sparkles } from '@react-three/drei';
import * as THREE from 'three';

const START = new THREE.Vector3(-4.2, 0, 1.6);
const END = new THREE.Vector3(4.2, 0, -1.4);
const MID = new THREE.Vector3(0, 0, 3.6);
const curve = new THREE.QuadraticBezierCurve3(START, MID, END);

function City() {
  const ref = useRef<THREE.InstancedMesh>(null);
  const blocks = useMemo(() => {
    const out: { x: number; z: number; h: number; c: THREE.Color }[] = [];
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let x = -7; x <= 7; x += 1.25)
      for (let z = -5; z <= 5; z += 1.25) {
        const p = new THREE.Vector3(x, 0, z);
        let near = Infinity;
        for (let i = 0; i <= 20; i++) near = Math.min(near, curve.getPoint(i / 20).distanceTo(p));
        if (near < 1.1) continue;
        const h = 0.3 + rnd() * rnd() * 3.2;
        out.push({ x: x + (rnd() - 0.5) * 0.3, z: z + (rnd() - 0.5) * 0.3, h, c: new THREE.Color().setHSL(0.0 + rnd() * 0.11, 0.5, 0.58 + rnd() * 0.14) });
      }
    return out;
  }, []);
  useFrame(() => {
    if (!ref.current || ref.current.userData.done) return;
    const m = new THREE.Matrix4();
    blocks.forEach((b, i) => {
      m.compose(new THREE.Vector3(b.x, b.h / 2, b.z), new THREE.Quaternion(), new THREE.Vector3(0.85, b.h, 0.85));
      ref.current!.setMatrixAt(i, m);
      ref.current!.setColorAt(i, b.c);
    });
    ref.current.instanceMatrix.needsUpdate = true;
    if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true;
    ref.current.userData.done = true;
  });
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, blocks.length]}>
      <boxGeometry />
      <meshStandardMaterial roughness={0.8} metalness={0.05} />
    </instancedMesh>
  );
}

function Pin({ position, color, pulse }: { position: THREE.Vector3; color: string; pulse?: boolean }) {
  const ring = useRef<THREE.Mesh>(null);
  useFrame((s) => {
    if (!ring.current) return;
    const k = pulse ? (s.clock.elapsedTime * 0.8) % 1 : 0.3;
    ring.current.scale.setScalar(0.6 + k * 1.6);
    (ring.current.material as THREE.MeshBasicMaterial).opacity = pulse ? 1 - k : 0.5;
  });
  return (
    <group position={position}>
      <Float speed={3} floatIntensity={0.5} rotationIntensity={0}>
        <mesh position={[0, 1.1, 0]} rotation={[Math.PI, 0, 0]}>
          <coneGeometry args={[0.32, 0.8, 24]} />
          <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.8} />
        </mesh>
        <mesh position={[0, 1.6, 0]}>
          <sphereGeometry args={[0.32, 24, 24]} />
          <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.8} />
        </mesh>
      </Float>
      <mesh ref={ring} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]}>
        <ringGeometry args={[0.5, 0.6, 48]} />
        <meshBasicMaterial color={color} transparent />
      </mesh>
    </group>
  );
}

function Scooter({ target }: { target: number }) {
  const g = useRef<THREE.Group>(null);
  const t = useRef(0);
  useFrame((s, dt) => {
    t.current = THREE.MathUtils.damp(t.current, target, 1.5, dt);
    const p = curve.getPoint(Math.min(0.999, t.current));
    const ahead = curve.getPoint(Math.min(1, t.current + 0.01));
    if (g.current) {
      g.current.position.set(p.x, 0.25 + Math.abs(Math.sin(s.clock.elapsedTime * 10)) * 0.03, p.z);
      g.current.lookAt(ahead.x, 0.25, ahead.z);
    }
  });
  return (
    <group ref={g}>
      <mesh position={[0, 0.12, 0]}>
        <boxGeometry args={[0.28, 0.16, 0.7]} />
        <meshStandardMaterial color="#8a1c2b" metalness={0.4} roughness={0.3} />
      </mesh>
      <mesh position={[0, 0.38, -0.18]}>
        <boxGeometry args={[0.36, 0.32, 0.32]} />
        <meshStandardMaterial color="#e8a317" emissive="#e8a317" emissiveIntensity={0.25} />
      </mesh>
      <mesh position={[0, 0.34, 0.26]}>
        <sphereGeometry args={[0.1, 16, 16]} />
        <meshStandardMaterial color="#ffe0b3" emissive="#fff2cc" emissiveIntensity={1.5} />
      </mesh>
      {[0.28, -0.28].map((z) => (
        <mesh key={z} position={[0, 0, z]} rotation={[0, Math.PI / 2, 0]}>
          <torusGeometry args={[0.1, 0.045, 8, 20]} />
          <meshStandardMaterial color="#111" />
        </mesh>
      ))}
      <pointLight position={[0, 0.4, 0.5]} intensity={4} distance={3} color="#ffd9a0" />
    </group>
  );
}

export interface TrackingProps {
  status: string;
  progress: number;
  restaurant: string;
}

export default function TrackingScene({ status, progress }: TrackingProps) {
  const target = status === 'DELIVERED' ? 1 : status === 'OUT_FOR_DELIVERY' ? Math.min(0.95, Math.max(0.08, (progress - 0.45) / 0.55)) : 0;
  return (
    <Canvas camera={{ position: [0, 7.5, 8.5], fov: 38 }} dpr={[1, 1.75]} gl={{ antialias: true, alpha: true }}>
      <Suspense fallback={null}>
        <fog attach="fog" args={['#f6e3bb', 12, 26]} />
        <ambientLight intensity={0.9} />
        <directionalLight position={[4, 8, 3]} intensity={1.8} color="#fff0cf" />
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[30, 30]} />
          <meshStandardMaterial color="#f1d9a8" roughness={1} />
        </mesh>
        <gridHelper args={[30, 30, '#d8b97c', '#e7cb97']} position={[0, 0.01, 0]} />
        <City />
        <QuadraticBezierLine start={START} end={END} mid={MID} color="#8a1c2b" lineWidth={3} dashed dashScale={8} />
        <Pin position={START} color="#e8a317" pulse={status === 'PREPARING' || status === 'ACCEPTED' || status === 'PLACED'} />
        <Pin position={END} color="#0f766e" pulse={status === 'OUT_FOR_DELIVERY'} />
        {status !== 'CANCELLED' && <Scooter target={target} />}
        {status === 'DELIVERED' && <Sparkles position={END.toArray()} count={60} scale={2.5} size={5} color="#e8a317" speed={1.2} />}
      </Suspense>
    </Canvas>
  );
}
