'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { motion } from 'motion/react';
import { Nav } from '@/components/ui/Nav';

const OrbCanvas = dynamic(() => import('@/components/three/OrbCanvas'), { ssr: false });

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
export const DIETS = [
  { v: 'veg', l: '🥦 Veg' },
  { v: 'eggetarian', l: '🥚 Eggetarian' },
  { v: 'jain', l: '🌿 Jain' },
  { v: 'nonveg', l: '🍗 Non-veg' },
];
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish', 'sesame'];

export function Chip({ on, children, onClick }: { on: boolean; children: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`rounded-full border px-3 py-1.5 text-sm transition ${on ? 'border-kumkum/70 bg-kumkum/15 font-medium text-kumkum' : 'border-kumkum/15 bg-white/5 text-white/65 hover:text-kumkum'}`}>
      {children}
    </button>
  );
}

const input = 'w-full rounded-xl border border-kumkum/20 bg-black/60 px-4 py-2.5 text-white outline-none placeholder:text-white/35 focus:border-kumkum/60';

function Form({ mode }: { mode: 'login' | 'signup' }) {
  const router = useRouter();
  const next = useSearchParams().get('next') || '/genie';
  const [f, setF] = useState({ name: '', email: '', password: '', city: 'Bengaluru', diet: 'veg', allergens: [] as string[], budget: 500, address_line: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    const body = mode === 'login' ? { email: f.email, password: f.password } : { ...f, address_line: f.address_line || undefined };
    const r = await fetch(`/api/auth/${mode}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(d.error?.details?.[0]?.message ? `${d.error.details[0].path?.join('.')}: ${d.error.details[0].message}` : d.error?.message || 'Something went wrong');
    router.push(next);
    router.refresh();
  };
  return (
    <motion.form initial={{ opacity: 0, y: 20, rotateX: 8 }} animate={{ opacity: 1, y: 0, rotateX: 0 }} transition={{ duration: 0.6 }} style={{ transformPerspective: 900 }} onSubmit={submit} className="glass w-full max-w-md space-y-4 rounded-3xl p-7">
      <h1 className="text-3xl font-semibold">{mode === 'login' ? <>Namaste, <span className="font-deva text-kumkum">स्वागत है</span></> : 'Create your Twiggy account'}</h1>
      {mode === 'signup' && <input className={input} placeholder="Your name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}
      <input className={input} type="email" required placeholder="Email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
      <input className={input} type="password" required minLength={mode === 'signup' ? 8 : 1} placeholder="Password (8+ characters)" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
      {mode === 'signup' && (
        <>
          <div>
            <p className="mb-2 text-xs uppercase tracking-widest text-white/50">Diet</p>
            <div className="flex flex-wrap gap-2">{DIETS.map((d) => <Chip key={d.v} on={f.diet === d.v} onClick={() => setF({ ...f, diet: d.v })}>{d.l}</Chip>)}</div>
          </div>
          <div>
            <p className="mb-2 text-xs uppercase tracking-widest text-white/50">Allergies</p>
            <div className="flex flex-wrap gap-2">
              {ALLERGENS.map((a) => (
                <Chip key={a} on={f.allergens.includes(a)} onClick={() => setF({ ...f, allergens: f.allergens.includes(a) ? f.allergens.filter((x) => x !== a) : [...f.allergens, a] })}>
                  {a.replace('_', ' ')}
                </Chip>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs text-white/50">
              City
              <select className={`${input} mt-1`} value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })}>
                {CITIES.map((c) => <option key={c} className="bg-[#fff6e2]">{c}</option>)}
              </select>
            </label>
            <label className="text-xs text-white/50">
              Default budget (₹)
              <input className={`${input} mt-1`} type="number" min={50} max={100000} value={f.budget} onChange={(e) => setF({ ...f, budget: Number(e.target.value) })} />
            </label>
          </div>
          <input className={input} placeholder="Delivery address (optional — defaults to city centre)" value={f.address_line} onChange={(e) => setF({ ...f, address_line: e.target.value })} />
        </>
      )}
      {err && <p className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-200">{err}</p>}
      <button disabled={busy} className="btn-primary w-full rounded-xl py-3 font-medium disabled:opacity-60">{busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Create account'}</button>
      <p className="text-center text-sm text-white/55">
        {mode === 'login' ? <>New here? <Link className="font-medium text-kumkum" href={`/signup?next=${encodeURIComponent(next)}`}>Create an account</Link></> : <>Have an account? <Link className="font-medium text-kumkum" href={`/login?next=${encodeURIComponent(next)}`}>Log in</Link></>}
      </p>
    </motion.form>
  );
}

export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  return (
    <main className="aurora relative min-h-screen">
      <div className="pointer-events-none absolute right-[-10%] top-[10%] h-[70vh] w-[70vh] opacity-70">
        <OrbCanvas mood="idle" />
      </div>
      <div className="relative z-10">
        <Nav me={null} />
        <div className="flex justify-center px-4 py-10">
          <Suspense>
            <Form mode={mode} />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
