'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Minus, Plus, Users } from 'lucide-react';
import { ALLERGENS, Chip, DIETS } from '@/components/ui/AuthPage';
import { rupees } from '@/components/ui/Md';

interface Dish { dish_id: string; name: string; price: number; veg_type: string; spice_level: number; category: string; allergens: string[]; rating: number }
interface Guest { name: string; subtotal: number; items: { dish_id: string; name: string; qty: number; line_total: number }[] }
interface Group {
  code: string;
  status: 'open' | 'closed';
  host_first_name: string;
  restaurant: { name: string; cuisine: string; rating: number; city: string; is_open: boolean };
  guests: Guest[];
  item_count: number;
  total: number;
  menu: Dish[];
}

const NAME_KEY = 'twiggy.group.guest';
const PREF_KEY = 'twiggy.group.prefs';
const Veg = ({ t }: { t: string }) => <span className={`inline-block h-3 w-3 shrink-0 rounded-sm border-2 ${t === 'veg' ? 'border-emerald-500' : t === 'egg' ? 'border-amber-500' : 'border-rose-600'}`} />;

/** Public guest page: no account. Friends pick dishes; the server checks each one against the host's rules and the guest's own. */
export default function GroupPage() {
  const { code } = useParams<{ code: string }>();
  const [g, setG] = useState<Group | null>(null);
  const [missing, setMissing] = useState(false);
  const [name, setName] = useState('');
  const [diet, setDiet] = useState<string>('');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  // Stored name/preferences are restored after mount (timers keep the first render identical to the server's).
  useEffect(() => {
    const t = setTimeout(() => {
      setName(localStorage.getItem(NAME_KEY) ?? '');
      try {
        const p = JSON.parse(localStorage.getItem(PREF_KEY) ?? '{}');
        setDiet(p.diet ?? '');
        setAllergens(p.allergens ?? []);
      } catch { /* ignore */ }
    }, 0);
    return () => clearTimeout(t);
  }, []);

  const load = useCallback(async () => {
    const r = await fetch(`/api/group/${code}`);
    if (r.status === 404) return setMissing(true);
    if (r.ok) setG(await r.json());
  }, [code]);
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const t = setInterval(load, 4000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [load]);

  const mine = useMemo(() => new Map((g?.guests.find((x) => x.name.toLowerCase() === name.trim().toLowerCase())?.items ?? []).map((i) => [i.dish_id, i.qty])), [g, name]);

  const setQty = async (dish: Dish, qty: number) => {
    if (!name.trim()) return setErr('Enter your name first so your friends can see what you picked.');
    setErr('');
    setBusy(dish.dish_id);
    localStorage.setItem(NAME_KEY, name.trim());
    localStorage.setItem(PREF_KEY, JSON.stringify({ diet, allergens }));
    const r = await fetch(`/api/group/${code}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guest: name.trim(), dish_id: dish.dish_id, qty: Math.max(0, qty), diet: diet || undefined, allergens }),
    });
    setBusy(null);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return setErr(d.error?.message ?? 'Could not add that dish.');
    setG(d);
  };

  if (missing) {
    return (
      <main className="aurora grid min-h-screen place-items-center px-6 text-center">
        <div className="glass max-w-md rounded-3xl p-8">
          <p className="font-deva text-3xl text-kumkum">क्षमा करें</p>
          <h1 className="mt-2 text-2xl font-semibold">This group link isn’t valid</h1>
          <p className="mt-2 text-sm text-white/60">Ask your friend to share a fresh link from Genie.</p>
          <Link href="/" className="btn-primary mt-5 inline-block rounded-full px-5 py-2.5 text-sm font-medium">Go to Twiggy</Link>
        </div>
      </main>
    );
  }
  if (!g) return <main className="aurora grid min-h-screen place-items-center"><div className="shimmer h-40 w-72 rounded-3xl" /></main>;

  const open = g.status === 'open';
  const categories = [...new Set(g.menu.map((d) => d.category))];
  return (
    <main className="aurora min-h-screen pb-24">
      <div className="toran" />
      <div className="mx-auto max-w-3xl px-4 py-6">
        <header className="mb-5 text-center">
          <p className="font-deva text-2xl text-kumkum">ट्विगी · साथ में ऑर्डर</p>
          <h1 className="mt-1 flex items-center justify-center gap-2 text-3xl font-semibold"><Users className="text-kumkum" size={26} /> {g.host_first_name}’s group order</h1>
          <p className="mt-1 text-sm text-white/65">{g.restaurant.name} · {g.restaurant.cuisine} · ★{g.restaurant.rating} · {g.restaurant.city}</p>
          <div className="divider-motif mx-auto mt-3 max-w-xs" />
        </header>

        {!open && <p className="glass mb-4 rounded-2xl p-4 text-center text-sm">This group order is closed — {g.host_first_name} is checking out. Ask for a new link to join another.</p>}

        <section className="glass mb-4 space-y-3 rounded-3xl p-5">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={24} placeholder="Your name" className="w-full rounded-xl border border-kumkum/20 bg-black/70 px-4 py-2.5 outline-none focus:border-kumkum/60" />
          <div>
            <p className="mb-1.5 text-xs uppercase tracking-widest text-white/50">Your diet (optional)</p>
            <div className="flex flex-wrap gap-2">
              {DIETS.map((d) => <Chip key={d.v} on={diet === d.v} onClick={() => setDiet(diet === d.v ? '' : d.v)}>{d.l}</Chip>)}
            </div>
          </div>
          <div>
            <p className="mb-1.5 text-xs uppercase tracking-widest text-white/50">Your allergies (optional)</p>
            <div className="flex flex-wrap gap-2">
              {ALLERGENS.map((a) => <Chip key={a} on={allergens.includes(a)} onClick={() => setAllergens(allergens.includes(a) ? allergens.filter((x) => x !== a) : [...allergens, a])}>{a.replace('_', ' ')}</Chip>)}
            </div>
          </div>
          <p className="text-xs text-white/50">The order is placed on {g.host_first_name}’s account, so the menu below is already limited to what suits them too. Dishes that break <em>your</em> diet or allergies are refused.</p>
        </section>

        {err && <p className="mb-3 rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-200">{err}</p>}

        {categories.map((c) => (
          <section key={c} className="mb-4">
            <h2 className="mb-2 px-1 font-display text-lg font-semibold capitalize">{c}</h2>
            <ul className="glass divide-y divide-kumkum/10 overflow-hidden rounded-3xl">
              {g.menu.filter((d) => d.category === c).map((d) => {
                const q = mine.get(d.dish_id) ?? 0;
                return (
                  <li key={d.dish_id} className="flex items-center gap-3 px-4 py-3">
                    <Veg t={d.veg_type} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{d.name}</p>
                      <p className="text-xs text-white/55">{rupees(d.price)} · {'🌶️'.repeat(Math.min(5, d.spice_level)) || 'not spicy'}{d.allergens.length ? ` · contains ${d.allergens.map((a) => a.replace('other:', '').replace('_', ' ')).join(', ')}` : ''}</p>
                    </div>
                    {q > 0 ? (
                      <div className="flex items-center gap-2">
                        <button disabled={!open || busy === d.dish_id} onClick={() => void setQty(d, q - 1)} className="grid h-8 w-8 place-items-center rounded-full bg-kumkum/10 text-kumkum"><Minus size={15} /></button>
                        <span className="w-5 text-center text-sm font-semibold">{q}</span>
                        <button disabled={!open || busy === d.dish_id} onClick={() => void setQty(d, q + 1)} className="grid h-8 w-8 place-items-center rounded-full bg-kumkum/10 text-kumkum"><Plus size={15} /></button>
                      </div>
                    ) : (
                      <button disabled={!open || busy === d.dish_id} onClick={() => void setQty(d, 1)} className="rounded-full border border-kumkum/40 px-4 py-1.5 text-sm font-medium text-kumkum hover:bg-kumkum/10 disabled:opacity-50">Add</button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}

        <section className="glass rounded-3xl p-5">
          <h2 className="mb-2 font-display text-lg font-semibold">Everyone’s picks</h2>
          {!g.guests.length ? <p className="text-sm text-white/55">Nothing added yet — be the first.</p> : (
            <ul className="space-y-2 text-sm">
              {g.guests.map((x) => (
                <li key={x.name} className="rounded-xl bg-kumkum/5 px-3 py-2">
                  <div className="flex justify-between"><span className="font-medium">{x.name}</span><span>{rupees(x.subtotal)}</span></div>
                  <p className="text-xs text-white/55">{x.items.map((i) => `${i.qty} × ${i.name}`).join(', ')}</p>
                </li>
              ))}
              <li className="flex justify-between border-t border-kumkum/15 pt-2 font-semibold"><span>{g.item_count} items</span><span>{rupees(g.total)}</span></li>
            </ul>
          )}
        </section>
      </div>
      <div className="toran fixed inset-x-0 bottom-0" />
    </main>
  );
}
