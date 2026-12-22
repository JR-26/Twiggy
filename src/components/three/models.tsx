'use client';

import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Float, MeshDistortMaterial, RoundedBox } from '@react-three/drei';
import * as THREE from 'three';

type GroupProps = React.ComponentProps<'group'>;

export function BiryaniBowl(props: GroupProps) {
  const bowl = useMemo(() => {
    const pts = [0, 0.15, 0.55, 0.85, 1.0, 1.02].map((y, i) => new THREE.Vector2([0.01, 0.45, 0.75, 0.95, 1.05, 1.08][i], y * 0.7));
    return new THREE.LatheGeometry(pts, 48);
  }, []);
  const grains = useMemo(
    () => Array.from({ length: 26 }, (_, i) => {
      const a = (i / 26) * Math.PI * 2 * 3.1;
      const r = 0.25 + ((i * 37) % 10) / 16;
      return [Math.cos(a) * r * 0.8, 0.78 + Math.sin(i) * 0.05 + (1 - r) * 0.18, Math.sin(a) * r * 0.8] as const;
    }),
    [],
  );
  return (
    <group {...props}>
      <mesh geometry={bowl}>
        <meshStandardMaterial color="#b8622c" metalness={0.85} roughness={0.25} side={THREE.DoubleSide} />
      </mesh>
      <mesh position={[0, 0.62, 0]} scale={[1, 0.45, 1]}>
        <sphereGeometry args={[0.98, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2]} />
        <meshStandardMaterial color="#f3d9a4" roughness={0.9} />
      </mesh>
      {grains.map((p, i) => (
        <mesh key={i} position={p as unknown as THREE.Vector3Tuple} rotation={[i, i * 2, 0]} scale={[0.05, 0.05, 0.13]}>
          <sphereGeometry args={[1, 8, 6]} />
          <meshStandardMaterial color={i % 3 === 0 ? '#ff9a1f' : i % 5 === 0 ? '#c0392b' : '#fff3d6'} roughness={0.6} />
        </mesh>
      ))}
      <mesh position={[0.25, 0.98, 0.1]} rotation={[0.3, 0, 0.5]}>
        <boxGeometry args={[0.04, 0.3, 0.12]} />
        <meshStandardMaterial color="#3fae5a" />
      </mesh>
    </group>
  );
}

export function Dosa(props: GroupProps) {
  return (
    <group {...props}>
      <mesh rotation={[0, 0, Math.PI / 2]}>
        <coneGeometry args={[0.45, 2.2, 40, 1, true]} />
        <meshStandardMaterial color="#d98a2b" roughness={0.55} side={THREE.DoubleSide} />
      </mesh>
      <mesh position={[0.95, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
        <torusGeometry args={[0.44, 0.04, 8, 32]} />
        <meshStandardMaterial color="#a65e14" roughness={0.7} />
      </mesh>
    </group>
  );
}

export function GulabJamun(props: GroupProps) {
  return (
    <group {...props}>
      <mesh position={[0, -0.12, 0]} scale={[1, 0.35, 1]}>
        <sphereGeometry args={[0.85, 32, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2]} />
        <meshStandardMaterial color="#e9e4dc" roughness={0.2} metalness={0.1} side={THREE.DoubleSide} />
      </mesh>
      {[[-0.28, 0.05, 0], [0.28, 0.05, 0.05], [0, 0.08, -0.3]].map((p, i) => (
        <mesh key={i} position={p as THREE.Vector3Tuple}>
          <sphereGeometry args={[0.27, 32, 32]} />
          <meshPhysicalMaterial color="#6b2a12" roughness={0.15} clearcoat={1} clearcoatRoughness={0.1} />
        </mesh>
      ))}
    </group>
  );
}

export function Chili(props: GroupProps) {
  const curve = useMemo(
    () => new THREE.CatmullRomCurve3([new THREE.Vector3(-0.9, 0.2, 0), new THREE.Vector3(-0.3, -0.1, 0.1), new THREE.Vector3(0.4, -0.15, 0), new THREE.Vector3(0.95, 0.25, -0.05)]),
    [],
  );
  return (
    <group {...props}>
      <mesh>
        <tubeGeometry args={[curve, 48, 0.16, 16, false]} />
        <meshPhysicalMaterial color="#e3122c" roughness={0.25} clearcoat={0.8} />
      </mesh>
      <mesh position={[0.92, 0.32, -0.05]}>
        <sphereGeometry args={[0.16, 16, 16]} />
        <meshPhysicalMaterial color="#e3122c" roughness={0.25} clearcoat={0.8} />
      </mesh>
      <mesh position={[-0.98, 0.28, 0]} rotation={[0, 0, 0.9]}>
        <cylinderGeometry args={[0.05, 0.09, 0.32, 12]} />
        <meshStandardMaterial color="#2f8f3a" />
      </mesh>
    </group>
  );
}

export function Samosa(props: GroupProps) {
  return (
    <group {...props}>
      <mesh rotation={[0.4, 0.3, 0]}>
        <tetrahedronGeometry args={[0.75, 0]} />
        <meshStandardMaterial color="#d99b3d" roughness={0.75} flatShading />
      </mesh>
    </group>
  );
}

export function ChaiCup(props: GroupProps) {
  return (
    <group {...props}>
      <mesh>
        <cylinderGeometry args={[0.42, 0.32, 0.8, 32, 1, true]} />
        <meshPhysicalMaterial color="#ffffff" transmission={0.6} roughness={0.1} thickness={0.2} side={THREE.DoubleSide} />
      </mesh>
      <mesh position={[0, 0.18, 0]}>
        <cylinderGeometry args={[0.4, 0.33, 0.38, 32]} />
        <meshStandardMaterial color="#b9773f" roughness={0.4} />
      </mesh>
      <mesh position={[0, -0.4, 0]}>
        <cylinderGeometry args={[0.32, 0.32, 0.03, 32]} />
        <meshPhysicalMaterial color="#ffffff" transmission={0.6} roughness={0.1} />
      </mesh>
    </group>
  );
}

export function Idli(props: GroupProps) {
  return (
    <group {...props}>
      {[[-0.35, 0, 0], [0.35, 0, 0], [0, 0.12, 0.3]].map((p, i) => (
        <mesh key={i} position={p as THREE.Vector3Tuple} scale={[1, 0.45, 1]}>
          <sphereGeometry args={[0.38, 32, 24]} />
          <meshStandardMaterial color="#fbf7ee" roughness={0.95} />
        </mesh>
      ))}
    </group>
  );
}

export function DeliveryBox(props: GroupProps) {
  return (
    <group {...props}>
      <RoundedBox args={[1, 0.8, 1]} radius={0.08} smoothness={4}>
        <meshStandardMaterial color="#ff8a1f" roughness={0.45} />
      </RoundedBox>
      <mesh position={[0, 0.41, 0]}>
        <boxGeometry args={[1.02, 0.02, 0.2]} />
        <meshStandardMaterial color="#7a2f00" />
      </mesh>
    </group>
  );
}

export type OrbMood = 'idle' | 'thinking' | 'speaking' | 'success' | 'listening';

const MOOD: Record<OrbMood, { color: string; distort: number; speed: number; ring: string }> = {
  idle: { color: '#ffb020', distort: 0.28, speed: 1.6, ring: '#d99a1e' },
  thinking: { color: '#6d4bd8', distort: 0.5, speed: 4.5, ring: '#8a6bff' },
  speaking: { color: '#ff7a1a', distort: 0.4, speed: 3, ring: '#e8a317' },
  success: { color: '#2e9e5b', distort: 0.25, speed: 2, ring: '#e8a317' },
  listening: { color: '#12a3b4', distort: 0.4, speed: 3.5, ring: '#0f766e' },
};

/** Genie as a brass diya: a living flame over a lotus-petal bowl, ringed by slowly turning rangoli circles. */
export function GenieOrb({ mood = 'idle', scale = 1 }: { mood?: OrbMood; scale?: number }) {
  const ring1 = useRef<THREE.Mesh>(null);
  const ring2 = useRef<THREE.Mesh>(null);
  const core = useRef<THREE.Mesh>(null);
  const color = useRef(new THREE.Color(MOOD.idle.color));
  const m = MOOD[mood];
  const bowl = useMemo(() => {
    const prof = [
      [0.01, 0], [0.5, 0.02], [0.8, 0.14], [1.0, 0.38], [1.05, 0.5], [0.9, 0.46], [0.7, 0.3], [0.01, 0.26],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    return new THREE.LatheGeometry(prof, 48);
  }, []);
  useFrame((state, dt) => {
    const t = state.clock.elapsedTime;
    color.current.lerp(new THREE.Color(m.color), Math.min(1, dt * 3));
    const mat = core.current?.material as THREE.MeshStandardMaterial | undefined;
    if (mat) {
      mat.color.copy(color.current);
      mat.emissive.copy(color.current).multiplyScalar(0.9);
    }
    if (ring1.current) ring1.current.rotation.z = t * (mood === 'thinking' ? 1.6 : 0.35);
    if (ring2.current) ring2.current.rotation.z = -t * (mood === 'thinking' ? 1.2 : 0.25);
    if (core.current) {
      const pulse = mood === 'speaking' ? 1 + Math.sin(t * 9) * 0.07 : mood === 'listening' ? 1 + Math.sin(t * 5) * 0.09 : 1 + Math.sin(t * 3) * 0.03;
      core.current.scale.set(0.5 * pulse, 0.85 * pulse * (1 + Math.sin(t * 7) * 0.03), 0.5 * pulse);
    }
  });
  return (
    <group scale={scale}>
      <Float speed={2} rotationIntensity={0.15} floatIntensity={0.5}>
        <group position={[0, -0.6, 0]} rotation={[0.25, 0, 0]}>
          <mesh geometry={bowl} position={[0, -0.2, 0]}>
            <meshStandardMaterial color="#c58a1a" metalness={0.9} roughness={0.28} side={THREE.DoubleSide} />
          </mesh>
          {Array.from({ length: 10 }, (_, i) => {
            const a = (i / 10) * Math.PI * 2;
            return (
              <mesh key={i} position={[Math.cos(a) * 1.05, -0.12, Math.sin(a) * 1.05]} rotation={[Math.PI / 2.4, -a + Math.PI / 2, 0]} scale={[0.2, 0.42, 0.08]}>
                <sphereGeometry args={[1, 16, 12]} />
                <meshStandardMaterial color={i % 2 ? '#d94b6a' : '#f08cae'} roughness={0.55} />
              </mesh>
            );
          })}
          <mesh position={[0, 0.1, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <circleGeometry args={[0.66, 32]} />
            <meshStandardMaterial color="#f7d77a" emissive="#f4b942" emissiveIntensity={0.5} roughness={0.4} />
          </mesh>
        </group>
        <mesh ref={core} position={[0, 0.35, 0]}>
          <sphereGeometry args={[1, 32, 32]} />
          <MeshDistortMaterial color={m.color} emissive={m.color} emissiveIntensity={1} roughness={0.2} distort={m.distort} speed={m.speed} />
        </mesh>
        <mesh position={[0, 0.35, 0]} scale={[0.85, 1.25, 0.85]}>
          <sphereGeometry args={[1, 24, 24]} />
          <meshBasicMaterial color={m.color} transparent opacity={0.16} depthWrite={false} />
        </mesh>
        <mesh ref={ring1} position={[0, -0.55, 0]} rotation={[Math.PI / 2.2, 0, 0]}>
          <torusGeometry args={[1.75, 0.022, 8, 96]} />
          <meshBasicMaterial color={m.ring} transparent opacity={0.85} />
        </mesh>
        <mesh ref={ring2} position={[0, -0.55, 0]} rotation={[Math.PI / 2.2, 0, 0]}>
          <torusGeometry args={[2.05, 0.014, 6, 12]} />
          <meshBasicMaterial color={m.ring} transparent opacity={0.6} />
        </mesh>
      </Float>
    </group>
  );
}
