'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { motion } from 'motion/react';
import { Copy, KeyRound, Trash2 } from 'lucide-react';
import { Nav, useMe, type Me } from '@/components/ui/Nav';
import { ALLERGENS, CITIES, Chip, DIETS } from '@/components/ui/AuthPage';

const input = 'w-full rounded-xl border border-kumkum/20 bg-black/70 px-4 py-2.5 text-white outline-none focus:border-kumkum/60';

interface Tok { id: string; prefix: string; name: string; expires_at: string; last_used_at: string | null }

function ProfileForm({ me }: { me: Me }) {
  const [f, setF] = useState({ diet: me.profile.diet, allergens: me.profile.allergens, city: me.profile.city, budget: me.profile.default_budget, address_line: me.profile.address_line });
  const [saved, setSaved] = useState('');
  const save = async () => {
    const r = await fetch('/api/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f) });
    setSaved(r.ok ? 'Saved ✓' : 'Could not save');
    setTimeout(() => setSaved(''), 2500);
  };
  return (
    <motion.section initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="glass space-y-5 rounded-3xl p-6">
      <h1 className="text-2xl font-semibold">Your food profile</h1>
      <p className="text-sm text-white/55">Genie and every connected assistant enforce these rules on the server — they can only be tightened per order, never loosened.</p>
      <div>
        <p className="mb-2 text-xs uppercase tracking-widest text-white/50">Diet</p>
        <div className="flex flex-wrap gap-2">{DIETS.map((d) => <Chip key={d.v} on={f.diet === d.v} onClick={() => setF({ ...f, diet: d.v })}>{d.l}</Chip>)}</div>
      </div>
      <div>
        <p className="mb-2 text-xs uppercase tracking-widest text-white/50">Allergies</p>
        <div className="flex flex-wrap gap-2">
          {ALLERGENS.map((a) => <Chip key={a} on={f.allergens.includes(a)} onClick={() => setF({ ...f, allergens: f.allergens.includes(a) ? f.allergens.filter((x) => x !== a) : [...f.allergens, a] })}>{a.replace('_', ' ')}</Chip>)}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs text-white/50">City<select className={`${input} mt-1`} value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })}>{CITIES.map((c) => <option key={c} className="bg-neutral-900">{c}</option>)}</select></label>
        <label className="text-xs text-white/50">Default budget (₹)<input type="number" className={`${input} mt-1`} value={f.budget} onChange={(e) => setF({ ...f, budget: Number(e.target.value) })} /></label>
      </div>
      <label className="block text-xs text-white/50">Delivery address<input className={`${input} mt-1`} value={f.address_line} onChange={(e) => setF({ ...f, address_line: e.target.value })} /></label>
      <div className="flex items-center gap-3">
        <button onClick={save} className="btn-primary rounded-xl px-5 py-2.5 font-medium text-white">Save profile</button>
        <span className="text-sm text-emerald-300">{saved}</span>
      </div>
    </motion.section>
  );
}

export default function ProfilePage() {
  const me = useMe();
  const router = useRouter();
  const [tokens, setTokens] = useState<Tok[]>([]);
  const [fresh, setFresh] = useState('');

  useEffect(() => {
    if (me === null) router.replace('/login?next=/profile');
  }, [me, router]);
  const loadTokens = useCallback(() => fetch('/api/tokens').then((r) => r.json()).then((d) => setTokens(d.tokens ?? [])), []);
  useEffect(() => {
    if (!me) return;
    let live = true;
    fetch('/api/tokens').then((r) => r.json()).then((d) => live && setTokens(d.tokens ?? []));
    return () => {
      live = false;
    };
  }, [me]);

  const createToken = async () => {
    const r = await fetch('/api/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'mcp-client' }) });
    const d = await r.json();
    setFresh(d.token);
    void loadTokens();
  };
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  return (
    <main className="aurora min-h-screen">
      <Nav me={me} />
      <div className="mx-auto grid max-w-6xl gap-6 px-4 py-6 sm:px-6 lg:grid-cols-2">
        {me && <ProfileForm key={me.id} me={me} />}

        <motion.section initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.08 }} className="glass space-y-4 rounded-3xl p-6">
          <h2 className="flex items-center gap-2 text-2xl font-semibold"><KeyRound className="text-orange-300" /> MCP access tokens</h2>
          <p className="text-sm text-white/55">Use a token to connect Claude Desktop, Cursor, ChatGPT or MCP Inspector to <code className="text-orange-200">{origin}/mcp</code>. Tokens are stored hashed and shown only once.</p>
          <button onClick={createToken} className="btn-primary rounded-xl px-5 py-2.5 font-medium text-white">Generate new token</button>
          {fresh && (
            <div className="space-y-2 rounded-2xl border border-emerald-400/30 bg-emerald-400/10 p-4">
              <p className="text-sm text-emerald-100">Copy it now — you won’t see it again:</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 break-all rounded-lg bg-black/40 p-2 text-xs">{fresh}</code>
                <button onClick={() => navigator.clipboard.writeText(fresh)} className="rounded-lg bg-white/10 p-2"><Copy size={14} /></button>
              </div>
              <p className="text-xs text-white/60">Cursor / VS Code config:</p>
              <pre className="overflow-x-auto rounded-lg bg-black/40 p-2 text-[11px]">{JSON.stringify({ mcpServers: { twiggy: { url: `${origin}/mcp`, headers: { Authorization: `Bearer ${fresh}` } } } }, null, 2)}</pre>
            </div>
          )}
          <ul className="space-y-2">
            {tokens.map((t) => (
              <li key={t.id} className="flex items-center gap-3 rounded-xl bg-white/[0.04] p-3 text-sm">
                <code className="text-white/80">{t.prefix}…</code>
                <span className="text-white/45">{t.name}</span>
                <span className="ml-auto text-xs text-white/40">{t.last_used_at ? `used ${new Date(t.last_used_at).toLocaleString()}` : 'never used'}</span>
                <button onClick={async () => { await fetch(`/api/tokens/${t.id}`, { method: 'DELETE' }); void loadTokens(); }} className="text-rose-300 hover:text-rose-200"><Trash2 size={15} /></button>
              </li>
            ))}
          </ul>
        </motion.section>
      </div>
    </main>
  );
}
