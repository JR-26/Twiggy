'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { CheckCircle2, ChevronDown, Copy, History, Loader2, Mic, MicOff, Plus, Send, ShoppingBag, Trash2, Users, Volume2, VolumeX, Wrench, X, XCircle } from 'lucide-react';
import { Nav, useMe } from '@/components/ui/Nav';
import { Md, rupees } from '@/components/ui/Md';
import type { OrbMood } from '@/components/three/models';

const OrbCanvas = dynamic(() => import('@/components/three/OrbCanvas'), { ssr: false });
const TrackingScene = dynamic(() => import('@/components/three/TrackingScene'), { ssr: false, loading: () => <div className="h-full w-full shimmer" /> });

interface ToolCall { id: string; tool: string; args: Record<string, unknown>; ok: boolean; error_code?: string; summary: string; ms: number; pending?: boolean }
interface CartItem { dish_id: string; name: string; qty: number; unit_price: number; line_total: number; veg_type: string; spice_level: number }
interface Cart { restaurant: { name: string } | null; items: CartItem[]; subtotal: number; total: number; eta_minutes: number | null; warnings: string[]; session_allergens?: string[] }
interface Preview { confirmation_id: string; total: number; eta_minutes: number; requires_reconfirmation: boolean; reconfirmation_reasons: string[]; expires_at: string }
interface Order { order_id: string; status: string; total: number; eta_minutes: number; eta_remaining_minutes: number; progress: number; restaurant: { name: string }; items: { name: string; qty: number }[]; cancellable?: boolean }
interface Msg { id: string; role: 'user' | 'genie' | 'system'; text: string; tools: ToolCall[]; options?: { label: string; value: string }[]; preview?: Preview; metrics?: { ms: number; tool_calls: number; nlu?: 'rules' | 'rules+llm'; reply?: 'llm' | 'template'; model?: string | null; cost_usd?: number; prompt_guard?: { score: number; flagged: boolean }; llm_note?: string }; done?: boolean }

const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const STEP_LABEL: Record<string, string> = { PLACED: 'Placed', ACCEPTED: 'Accepted', PREPARING: 'Preparing', OUT_FOR_DELIVERY: 'On the way', DELIVERED: 'Delivered', CANCELLED: 'Cancelled' };
const STATUS_MSG: Record<string, string> = {
  ACCEPTED: '✅ The restaurant accepted your order.',
  PREPARING: '👩‍🍳 Your food is being prepared.',
  OUT_FOR_DELIVERY: '🛵 Your order is out for delivery!',
  DELIVERED: '🎉 Delivered. Enjoy your meal!',
  CANCELLED: '❌ Order cancelled.',
};
const uid = () => Math.random().toString(36).slice(2, 10);
const CONV_KEY = 'twiggy.conversation';

interface GroupInfo { code: string; restaurant: string }
interface GroupLive { status: 'open' | 'closed'; item_count: number; total: number; guests: { name: string; subtotal: number; items: { name: string; qty: number }[] }[] }
interface WeatherCard { weather: { temp_c: number; description: string; city: string } | null; suggestion: { headline: string; reason: string; emoji: string; chips: string[] } }

interface ConvSummary { id: string; title: string; updated_at: string; count: number }
const EXAMPLES = ['Something spicy under ₹300 that arrives in 30 minutes, no peanuts', 'Paneer butter masala and 2 butter naan', 'Kuch meetha chahiye, 200 ke andar'];

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

type SR = { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null };

export default function GeniePage() {
  const me = useMe();
  const meRef = useRef(me);
  meRef.current = me;
  const router = useRouter();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [mood, setMood] = useState<OrbMood>('idle');
  const [cart, setCart] = useState<Cart | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [phase, setPhase] = useState('idle');
  const [profileOverride, setProfileOverride] = useState<{ diet: string; allergens: string[]; city: string; default_budget: number; session?: string[] } | null>(null);
  const [tts, setTts] = useState(false);
  const [listening, setListening] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const srRef = useRef<SR | null>(null);
  const booted = useRef(false);
  const convRef = useRef<string | null>(null);
  const ttsRef = useRef(false);
  const ttsTouched = useRef(false);
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);
  const [convos, setConvos] = useState<ConvSummary[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [group, setGroup] = useState<GroupInfo | null>(null);
  const [weatherCard, setWeatherCard] = useState<WeatherCard | null>(null);

  useEffect(() => {
    if (!me) return;
    fetch('/api/weather').then((r) => (r.ok ? r.json() : null)).then((d) => d && setWeatherCard(d)).catch(() => undefined);
  }, [me]);

  useEffect(() => {
    if (me === null) router.replace('/login?next=/genie');
  }, [me, router]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' });
  }, [msgs]);

  const stopSpeech = useCallback(() => {
    utterance.current = null;
    if (typeof window !== 'undefined') window.speechSynthesis?.cancel();
  }, []);

  // Muting silences the current sentence immediately; leaving the page never leaves a voice talking.
  useEffect(() => {
    ttsRef.current = tts;
    if (!tts) stopSpeech();
  }, [tts, stopSpeech]);
  useEffect(() => stopSpeech, [stopSpeech]);

  const speak = useCallback((text: string) => {
    if (!ttsRef.current || typeof window === 'undefined' || !window.speechSynthesis) return;
    const clean = text.replace(/\*\*/g, '').replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, '').replace(/₹/g, 'rupees ');
    if (!clean.trim()) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(clean.slice(0, 600));
    u.lang = 'en-IN';
    u.rate = 1.05;
    u.onend = () => { if (utterance.current === u) utterance.current = null; };
    utterance.current = u;
    window.speechSynthesis.speak(u);
  }, []);

  const refreshConvos = useCallback(() => {
    fetch('/api/conversations').then((r) => r.json()).then((d) => setConvos(d.conversations ?? [])).catch(() => undefined);
  }, []);

  const ensureConversation = useCallback(async () => {
    if (convRef.current) return convRef.current;
    const r = await fetch('/api/conversations', { method: 'POST' });
    const d = await r.json();
    convRef.current = d.id as string;
    sessionStorage.setItem(CONV_KEY, d.id);
    return d.id as string;
  }, []);

  const send = useCallback(async (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    stopSpeech();
    setBusy(true);
    setMood('thinking');
    setInput('');
    const gid = uid();
    setMsgs((m) => [...m.map((x) => ({ ...x, options: undefined })), { id: uid(), role: 'user', text: message, tools: [] }, { id: gid, role: 'genie', text: '', tools: [] }]);
    const patch = (fn: (m: Msg) => Msg) => setMsgs((all) => all.map((x) => (x.id === gid ? fn(x) : x)));
    let full = '';
    let placed = false;
    try {
      const conversation_id = await ensureConversation();
      const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, conversation_id }) });
      if (!res.ok || !res.body) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error?.message || 'Request failed');
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const e = JSON.parse(line);
          if (e.type === 'text') {
            full += e.delta;
            setMood('speaking');
            patch((m) => ({ ...m, text: m.text + e.delta }));
          } else if (e.type === 'tool') {
            const call: ToolCall = { ...e.call, pending: e.phase === 'start' };
            patch((m) => ({ ...m, tools: m.tools.some((t) => t.id === call.id) ? m.tools.map((t) => (t.id === call.id ? call : t)) : [...m.tools, call] }));
          } else if (e.type === 'cart') setCart(e.cart);
          else if (e.type === 'preview') patch((m) => ({ ...m, preview: e.preview }));
          else if (e.type === 'order') {
            setOrder(e.order);
            if (e.order.status === 'PLACED') placed = true;
          } else if (e.type === 'options') patch((m) => ({ ...m, options: e.options }));
          else if (e.type === 'state') setPhase(e.phase);
          else if (e.type === 'profile') setProfileOverride(e.profile);
          else if (e.type === 'group') setGroup({ code: e.group.code, restaurant: e.group.restaurant });
          else if (e.type === 'done') patch((m) => ({ ...m, metrics: e.metrics, done: true }));
        }
      }
    } catch (err) {
      patch((m) => ({ ...m, text: m.text || `⚠️ ${err instanceof Error ? err.message : 'Something went wrong'}`, done: true }));
    } finally {
      setBusy(false);
      setMood(placed ? 'success' : 'idle');
      if (placed) setTimeout(() => setMood('idle'), 4000);
      speak(full);
      refreshConvos();
    }
  }, [busy, speak, stopSpeech, ensureConversation, refreshConvos]);

  const loadPanels = useCallback((conversationId?: string | null) => {
    const q = conversationId ? `?conversation_id=${conversationId}` : '';
    return fetch(`/api/chat/state${q}`)
      .then((r) => r.json())
      .then((s) => {
        setCart(s.cart);
        setPhase(s.phase);
        if (s.order && !['DELIVERED', 'CANCELLED'].includes(s.order.status)) setOrder(s.order);
      });
  }, []);

  const openConversation = useCallback(async (id: string) => {
    stopSpeech();
    const r = await fetch(`/api/conversations/${id}`);
    if (!r.ok) {
      sessionStorage.removeItem(CONV_KEY);
      return false;
    }
    const d = await r.json();
    convRef.current = id;
    sessionStorage.setItem(CONV_KEY, id);
    setMsgs((d.messages as Msg[]).map((m, i, all) => ({ ...m, tools: (m.tools ?? []).map((t) => ({ ...t, pending: false })), options: i === all.length - 1 ? m.options : undefined, done: true })));
    setPhase(d.phase);
    setGroup(d.group_code ? { code: d.group_code, restaurant: '' } : null);
    const pr = d.prefs as { diet?: string; budget?: number } | null;
    const base = meRef.current?.profile;
    setProfileOverride(base && (pr?.diet || pr?.budget) ? { ...base, diet: pr.diet ?? base.diet, default_budget: pr.budget ?? base.default_budget, session: [...(pr.diet ? ['diet'] : []), ...(pr.budget ? ['budget'] : [])] } : null);
    setHistoryOpen(false);
    void loadPanels(id);
    return true;
  }, [stopSpeech, loadPanels]);

  // Restore panels on first load. The chat itself starts empty (or resumes this tab's last chat) — Genie never speaks first.
  useEffect(() => {
    if (!me || booted.current) return;
    booted.current = true;
    refreshConvos();
    const last = sessionStorage.getItem(CONV_KEY);
    void (last ? openConversation(last) : Promise.resolve(false)).then((ok) => {
      if (!ok) void loadPanels(null);
    });
  }, [me, refreshConvos, openConversation, loadPanels]);

  const newChat = async () => {
    if (busy) return;
    stopSpeech();
    sessionStorage.removeItem(CONV_KEY);
    convRef.current = null;
    await fetch('/api/chat/reset', { method: 'POST' });
    setMsgs([]);
    setCart(null);
    setPhase('idle');
    setProfileOverride(null);
    setGroup(null);
    setHistoryOpen(false);
    setInput('');
  };

  const removeConversation = async (id: string) => {
    await fetch(`/api/conversations/${id}`, { method: 'DELETE' });
    if (convRef.current === id) {
      sessionStorage.removeItem(CONV_KEY);
      convRef.current = null;
      setMsgs([]);
      setPhase('idle');
    }
    refreshConvos();
  };

  // G3: live order tracking pushed into the chat over SSE
  const orderId = order?.order_id;
  const orderLive = order && !['DELIVERED', 'CANCELLED'].includes(order.status);
  useEffect(() => {
    if (!orderId || !orderLive) return;
    const es = new EventSource(`/api/orders/${orderId}/stream`);
    let last = '';
    es.addEventListener('status', (ev) => {
      const o: Order = JSON.parse((ev as MessageEvent).data);
      setOrder(o);
      if (last && last !== o.status && STATUS_MSG[o.status]) setMsgs((m) => [...m, { id: uid(), role: 'system', text: `${STATUS_MSG[o.status]}${o.status === 'OUT_FOR_DELIVERY' ? ` About ${o.eta_remaining_minutes} min away.` : ''}`, tools: [] }]);
      last = o.status;
      if (o.status === 'DELIVERED' || o.status === 'CANCELLED') es.close();
    });
    es.onerror = () => es.close();
    return () => es.close();
  }, [orderId, orderLive]);

  const toggleMic = () => {
    const W = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
    const Ctor = W.SpeechRecognition || W.webkitSpeechRecognition;
    if (!Ctor) return alert('Voice input is not supported in this browser. Try Chrome or Edge.');
    if (listening) return srRef.current?.stop();
    stopSpeech();
    const sr = new Ctor();
    sr.lang = 'en-IN';
    sr.interimResults = true;
    sr.continuous = false;
    let finalText = '';
    sr.onresult = (e) => {
      const r = Array.from(e.results as ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>);
      const text = r.map((x) => x[0].transcript).join('');
      setInput(text);
      if (r[r.length - 1]?.isFinal) finalText = text;
    };
    sr.onend = () => {
      setListening(false);
      setMood('idle');
      if (finalText) void send(finalText);
    };
    sr.onerror = () => setListening(false);
    srRef.current = sr;
    setListening(true);
    setMood('listening');
    if (!ttsTouched.current) setTts(true); // speak back after voice input, unless the user has chosen otherwise
    sr.start();
  };

  const toggleTts = () => {
    ttsTouched.current = true;
    setTts((v) => !v);
  };

  const awaitingYes = phase === 'awaiting_confirmation' || phase === 'awaiting_reconfirmation';
  const prof = profileOverride ?? me?.profile;

  return (
    <main className="aurora relative flex h-screen flex-col overflow-hidden">
      <Nav me={me} />
      <div className="mx-auto grid w-full max-w-7xl flex-1 gap-4 overflow-hidden px-3 pb-3 sm:px-6 lg:grid-cols-12">
        {/* Chat */}
        <section className="glass relative flex min-h-0 flex-col overflow-hidden rounded-3xl lg:col-span-8">
          <div className="flex items-center gap-3 border-b border-kumkum/15 px-4 py-2">
            <div className="h-16 w-16 shrink-0">
              <OrbCanvas mood={mood} />
            </div>
            <div className="min-w-0 flex-1">
              <p className="font-display text-lg font-semibold">Genie <span className="font-deva text-base font-normal text-kumkum">जिन्न</span></p>
              <p className="truncate text-xs text-white/55">
                {mood === 'thinking' ? 'Thinking… calling Twiggy tools' : mood === 'listening' ? 'Listening…' : prof ? `${prof.diet}${profileOverride?.session?.includes('diet') ? ' (this chat)' : ''} · ${prof.allergens.length ? 'no ' + prof.allergens.join(', no ').replaceAll('_', ' ') : 'no allergies'} · ${prof.city} · budget ${rupees(prof.default_budget)}${profileOverride?.session?.includes('budget') ? ' (this chat)' : ''}` : ''}
              </p>
            </div>
            <button onClick={() => { setHistoryOpen((v) => !v); refreshConvos(); }} title="Chat history" className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm hover:bg-kumkum/10 hover:text-kumkum ${historyOpen ? 'bg-kumkum/10 text-kumkum' : 'text-white/65'}`}>
              <History size={16} /> <span className="hidden sm:inline">History</span>
            </button>
            <button onClick={toggleTts} title={tts ? 'Mute voice replies' : 'Turn on voice replies'} aria-pressed={tts} className={`rounded-full p-2 hover:bg-kumkum/10 hover:text-kumkum ${tts ? 'text-kumkum' : 'text-white/55'}`}>
              {tts ? <Volume2 size={18} /> : <VolumeX size={18} />}
            </button>
            <button onClick={newChat} disabled={busy} title="New chat" className="flex items-center gap-1.5 rounded-full bg-kumkum/10 px-3 py-1.5 text-sm font-medium text-kumkum hover:bg-kumkum/20 disabled:opacity-50">
              <Plus size={16} /> <span className="hidden sm:inline">New chat</span>
            </button>
          </div>

          <AnimatePresence>
            {historyOpen && (
              <motion.aside initial={{ x: '-100%' }} animate={{ x: 0 }} exit={{ x: '-100%' }} transition={{ type: 'spring', damping: 30, stiffness: 320 }} className="absolute inset-y-0 left-0 z-20 flex w-72 max-w-[85%] flex-col border-r border-kumkum/20 bg-[#fff8e8] shadow-2xl">
                <div className="flex items-center justify-between border-b border-kumkum/15 px-4 py-3">
                  <h2 className="font-display text-lg font-semibold">Past chats</h2>
                  <button onClick={() => setHistoryOpen(false)} className="rounded-full p-1 text-white/55 hover:text-kumkum" title="Close"><X size={18} /></button>
                </div>
                <div className="scroll-thin flex-1 space-y-1 overflow-y-auto p-2">
                  {convos.length === 0 && <p className="px-3 py-8 text-center text-sm text-white/50">No saved chats yet. Your conversations appear here.</p>}
                  {convos.map((c) => (
                    <div key={c.id} className={`group flex items-center gap-1 rounded-xl pr-1 ${convRef.current === c.id ? 'bg-kumkum/10' : 'hover:bg-kumkum/5'}`}>
                      <button onClick={() => void openConversation(c.id)} className="min-w-0 flex-1 px-3 py-2 text-left">
                        <p className="truncate text-sm font-medium">{c.title}</p>
                        <p className="text-[11px] text-white/50">{ago(c.updated_at)} · {Math.ceil(c.count / 2)} message{c.count > 2 ? 's' : ''}</p>
                      </button>
                      <button onClick={() => void removeConversation(c.id)} title="Delete chat" className="rounded-full p-1.5 text-white/35 hover:text-rose-300"><Trash2 size={15} /></button>
                    </div>
                  ))}
                </div>
                <Link href="/orders" className="border-t border-kumkum/15 px-4 py-3 text-sm font-medium text-kumkum hover:bg-kumkum/5">View my placed orders →</Link>
              </motion.aside>
            )}
          </AnimatePresence>

          <div ref={scroller} className="scroll-thin flex-1 space-y-4 overflow-y-auto px-4 py-5">
            {msgs.length === 0 && (
              <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-4 text-center">
                <p className="font-deva text-4xl text-kumkum">नमस्ते</p>
                <p className="font-display text-xl font-semibold">What are you craving today?</p>
                <p className="text-sm text-white/60">Tell Genie in your own words — English, Hindi or Hinglish. It checks your diet and allergies on every dish.</p>
                <div className="divider-motif w-full" />
                {weatherCard && (
                  <div className="w-full rounded-2xl border border-mor/25 bg-mor/5 px-4 py-3 text-left">
                    <p className="text-sm font-medium">{weatherCard.suggestion.emoji} {weatherCard.weather ? weatherCard.suggestion.headline : 'Right now'}</p>
                    <p className="text-xs text-white/60">{weatherCard.suggestion.reason}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {weatherCard.suggestion.chips.slice(0, 4).map((c) => (
                        <button key={c} onClick={() => void send(c)} className="rounded-full border border-mor/30 bg-black/60 px-2.5 py-1 text-xs text-mor hover:bg-mor/10">{c}</button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap justify-center gap-2">
                  <button onClick={() => void send('Start a group order')} className="flex items-center gap-1.5 rounded-full border border-kumkum/40 bg-kumkum/10 px-3 py-1.5 text-xs font-medium text-kumkum transition hover:bg-kumkum/20"><Users size={13} /> Order with friends</button>
                  {EXAMPLES.map((ex) => (
                    <button key={ex} onClick={() => setInput(ex)} className="rounded-full border border-kumkum/25 bg-marigold/10 px-3 py-1.5 text-xs text-kumkum transition hover:bg-marigold/25">{ex}</button>
                  ))}
                </div>
              </div>
            )}
            <AnimatePresence initial={false}>
              {msgs.map((m) => (
                <motion.div key={m.id} initial={{ opacity: 0, y: 12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.25 }} className={m.role === 'user' ? 'flex justify-end' : m.role === 'system' ? 'flex justify-center' : 'flex justify-start'}>
                  {m.role === 'system' ? (
                    <div className="rounded-full border border-emerald-400/20 bg-emerald-400/10 px-4 py-1.5 text-sm text-emerald-100">{m.text}</div>
                  ) : m.role === 'user' ? (
                    <div className="max-w-[80%] rounded-2xl rounded-br-md bg-gradient-to-br from-[#a3283a] to-[#6e1423] px-4 py-2.5 text-[15px] text-[#fff4d6] shadow-md">{m.text}</div>
                  ) : (
                    <div className="max-w-[88%] space-y-2">
                      {m.tools.length > 0 && <ToolTrace tools={m.tools} />}
                      {(m.text || !m.done) && (
                        <div className="rounded-2xl rounded-bl-md border border-kumkum/15 bg-[#fffdf6] px-4 py-3 text-[15px] leading-relaxed text-white/90 shadow-sm">
                          {m.text ? <Md text={m.text} /> : <span className="inline-flex items-center gap-2 text-white/50"><Loader2 size={14} className="animate-spin" /> Genie is working…</span>}
                        </div>
                      )}
                      {m.metrics && (
                        <p className="px-1 text-[10px] text-white/30">
                          {m.metrics.nlu === 'rules+llm' ? `🧠 ${m.metrics.model?.split('/').pop() ?? 'LLM'} understanding` : `⚙️ built-in understanding${m.metrics.llm_note ? ` (${m.metrics.llm_note})` : ''}`} · {m.metrics.reply === 'llm' ? `✨ ${m.metrics.model?.split('/').pop() ?? 'LLM'} reply` : 'verified template reply'} · {(m.metrics.ms / 1000).toFixed(1)}s
                          {m.metrics.prompt_guard && m.metrics.prompt_guard.score >= 0 ? ` · 🛡️ Prompt Guard ${m.metrics.prompt_guard.score.toFixed(3)}` : ''}
                          {m.metrics.cost_usd ? ` · $${m.metrics.cost_usd.toFixed(5)}` : ''}
                        </p>
                      )}
                      {m.options && !busy && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {m.options.map((o) => (
                            <button key={o.value} onClick={() => send(o.value)} className="rounded-full border border-kumkum/30 bg-marigold/15 px-3 py-1.5 text-sm text-kumkum transition hover:bg-marigold/30">
                              {o.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </motion.div>
              ))}
            </AnimatePresence>
          </div>

          {(awaitingYes && cart?.items.length) || order ? (
            <div className="flex items-center gap-3 border-t border-white/10 px-4 py-2 text-sm lg:hidden">
              {order && <span className="truncate text-emerald-200">🛵 {STEP_LABEL[order.status] ?? order.status}{order.status !== 'DELIVERED' && order.status !== 'CANCELLED' ? ` · ~${order.eta_remaining_minutes} min` : ''}</span>}
              {awaitingYes && cart?.items.length ? (
                <button onClick={() => send(phase === 'awaiting_reconfirmation' ? 'yes, I am sure' : 'yes')} disabled={busy} className="btn-primary ml-auto rounded-full px-4 py-1.5 font-medium text-white">
                  Place · {rupees(cart.total)}
                </button>
              ) : null}
            </div>
          ) : null}

          <form onSubmit={(e) => { e.preventDefault(); void send(input); }} className="flex items-center gap-2 border-t border-kumkum/15 p-3">
            <button type="button" onClick={toggleMic} className={`relative grid h-11 w-11 shrink-0 place-items-center rounded-full ${listening ? 'bg-mor text-black' : 'bg-kumkum/10 text-kumkum hover:bg-kumkum/20'}`} title="Speak your order">
              {listening && <span className="pulse-ring absolute inset-0 rounded-full bg-mor/50" />}
              {listening ? <MicOff size={18} /> : <Mic size={18} />}
            </button>
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={awaitingYes ? 'Reply “yes” to place the order, or ask for a change…' : 'e.g. something spicy under ₹300 in 30 min, no peanuts'} className="h-11 flex-1 rounded-full border border-kumkum/20 bg-black/70 px-4 text-white outline-none placeholder:text-white/40 focus:border-kumkum/60" maxLength={1000} />
            <button disabled={busy || !input.trim()} className="btn-primary grid h-11 w-11 shrink-0 place-items-center rounded-full disabled:opacity-40">
              {busy ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />}
            </button>
          </form>
        </section>

        {/* Side panels */}
        <aside className="scroll-thin hidden min-h-0 flex-col gap-4 overflow-y-auto lg:col-span-4 lg:flex">
          {group && <GroupPanel group={group} busy={busy} onPlace={() => void send('place the group order')} onDismiss={() => setGroup(null)} />}
          <CartPanel cart={cart} awaitingYes={awaitingYes} phase={phase} onYes={() => send(phase === 'awaiting_reconfirmation' ? 'yes, I am sure' : 'yes')} busy={busy} />
          {order && <TrackingPanel order={order} onCancel={() => send('cancel my order')} />}
        </aside>
      </div>
    </main>
  );
}

function ToolTrace({ tools }: { tools: ToolCall[] }) {
  const [open, setOpen] = useState(false);
  const total = tools.reduce((s, t) => s + (t.ms || 0), 0);
  const pending = tools.some((t) => t.pending);
  return (
    <div className="rounded-2xl border border-white/10 bg-black/30 text-xs">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2 text-white/60 hover:text-white">
        {pending ? <Loader2 size={13} className="animate-spin text-violet-300" /> : <Wrench size={13} className="text-violet-300" />}
        <span className="font-mono">
          {tools.length} MCP tool call{tools.length > 1 ? 's' : ''} · {total} ms
        </span>
        <span className="truncate text-white/40">{tools.map((t) => t.tool).join(' → ')}</span>
        <ChevronDown size={14} className={`ml-auto shrink-0 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.ol initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="space-y-1.5 overflow-hidden px-3 pb-3">
            {tools.map((t) => (
              <li key={t.id} className="rounded-xl bg-white/[0.04] p-2">
                <div className="flex items-center gap-2 font-mono">
                  {t.pending ? <Loader2 size={12} className="animate-spin" /> : t.ok ? <CheckCircle2 size={12} className="text-emerald-400" /> : <XCircle size={12} className="text-rose-400" />}
                  <span className="text-white">{t.tool}</span>
                  {!t.ok && t.error_code && <span className="rounded bg-rose-500/20 px-1.5 text-rose-200">{t.error_code}</span>}
                  <span className="ml-auto text-white/40">{t.ms} ms</span>
                </div>
                {Object.keys(t.args ?? {}).length > 0 && <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all text-[11px] text-white/45">{JSON.stringify(t.args)}</pre>}
                {t.summary && <p className="mt-1 text-white/60">{t.summary.slice(0, 220)}</p>}
              </li>
            ))}
          </motion.ol>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Live view of the group order this chat is hosting: the shareable link and everyone's picks, refreshed every few seconds. */
function GroupPanel({ group, busy, onPlace, onDismiss }: { group: GroupInfo; busy: boolean; onPlace: () => void; onDismiss: () => void }) {
  const [live, setLive] = useState<(GroupLive & { restaurant?: { name: string } }) | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let stop = false;
    const tick = () => fetch(`/api/group/${group.code}`).then((r) => (r.ok ? r.json() : null)).then((d) => !stop && d && setLive(d)).catch(() => undefined);
    void tick();
    const t = setInterval(tick, 4000);
    return () => { stop = true; clearInterval(t); };
  }, [group.code]);
  const link = typeof window !== 'undefined' ? `${window.location.origin}/group/${group.code}` : `/group/${group.code}`;
  const open = live?.status !== 'closed';
  return (
    <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="glass rounded-3xl p-5">
      <div className="mb-2 flex items-center gap-2">
        <Users size={18} className="text-kumkum" />
        <h2 className="font-display text-lg font-semibold">Group order</h2>
        <span className="ml-auto truncate text-xs text-white/55">{live?.restaurant?.name ?? group.restaurant}</span>
        <button onClick={onDismiss} title="Hide" className="text-white/35 hover:text-kumkum"><X size={15} /></button>
      </div>
      <div className="flex items-center gap-2 rounded-xl border border-kumkum/20 bg-black/60 px-3 py-2 text-xs">
        <span className="min-w-0 flex-1 truncate font-mono">{link}</span>
        <button onClick={() => { void navigator.clipboard?.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1500); }} className="flex items-center gap-1 text-kumkum"><Copy size={13} /> {copied ? 'Copied' : 'Copy'}</button>
      </div>
      {!live?.guests.length ? (
        <p className="py-4 text-center text-sm text-white/50">Waiting for friends to add dishes…</p>
      ) : (
        <ul className="mt-3 space-y-2 text-sm">
          {live.guests.map((g) => (
            <li key={g.name} className="rounded-xl bg-kumkum/5 px-3 py-2">
              <div className="flex justify-between"><span className="font-medium">{g.name}</span><span>{rupees(g.subtotal)}</span></div>
              <p className="text-xs text-white/55">{g.items.map((i) => `${i.qty} × ${i.name}`).join(', ')}</p>
            </li>
          ))}
          <li className="flex justify-between border-t border-kumkum/15 pt-2 font-semibold"><span>{live.item_count} items</span><span>{rupees(live.total)}</span></li>
        </ul>
      )}
      {open ? (
        <button onClick={onPlace} disabled={busy || !live?.item_count} className="btn-primary mt-3 w-full rounded-xl py-2.5 text-sm font-medium disabled:opacity-50">Everyone’s done — place the group order</button>
      ) : (
        <p className="mt-3 text-center text-xs text-white/50">Link closed — the picks are in your cart.</p>
      )}
    </motion.div>
  );
}

function CartPanel({ cart, awaitingYes, phase, onYes, busy }: { cart: Cart | null; awaitingYes: boolean; phase: string; onYes: () => void; busy: boolean }) {
  const items = cart?.items ?? [];
  return (
    <motion.div layout className="glass rounded-3xl p-5">
      <div className="mb-3 flex items-center gap-2">
        <ShoppingBag size={18} className="text-kumkum" />
        <h2 className="font-display text-lg font-semibold">Live cart <span className="font-deva text-sm font-normal text-kumkum">थाली</span></h2>
        {cart?.restaurant && <span className="ml-auto truncate text-xs text-white/50">{cart.restaurant.name}</span>}
      </div>
      {!items.length ? (
        <p className="py-6 text-center text-sm text-white/40">Your cart is empty. Tell Genie what you’re craving.</p>
      ) : (
        <>
          <ul className="space-y-2">
            <AnimatePresence initial={false}>
              {items.map((i) => (
                <motion.li key={i.dish_id} layout initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="flex items-center gap-3 rounded-2xl bg-white/[0.04] p-3">
                  <span className={`h-3 w-3 shrink-0 rounded-sm border-2 ${i.veg_type === 'veg' ? 'border-emerald-400' : i.veg_type === 'egg' ? 'border-amber-300' : 'border-rose-500'}`} title={i.veg_type} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{i.name}</p>
                    <p className="text-xs text-white/45">{'🌶️'.repeat(Math.max(0, Math.min(5, i.spice_level))) || 'not spicy'} · {rupees(i.unit_price)}</p>
                  </div>
                  <span className="rounded-lg bg-white/10 px-2 py-0.5 text-xs">×{i.qty}</span>
                  <span className="w-16 text-right text-sm font-medium">{rupees(i.line_total)}</span>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
          <div className="mt-4 space-y-1 border-t border-white/10 pt-3 text-sm">
            <div className="flex justify-between text-white/60"><span>Delivery</span><span>Free</span></div>
            <div className="flex justify-between text-base font-semibold"><span>Total</span><span>{rupees(cart!.total)}</span></div>
            {cart!.eta_minutes != null && <p className="text-xs text-white/50">Arrives in ~{cart!.eta_minutes} min (prep + travel)</p>}
            {!!cart!.session_allergens?.length && <p className="text-xs text-amber-200/80">Also avoiding for this order: {cart!.session_allergens.join(', ').replaceAll('_', ' ')}</p>}
            {cart!.warnings.map((w) => <p key={w} className="text-xs text-rose-300">{w}</p>)}
          </div>
          {awaitingYes && (
            <button onClick={onYes} disabled={busy} className="btn-primary mt-4 w-full rounded-xl py-3 font-medium text-white disabled:opacity-50">
              {phase === 'awaiting_reconfirmation' ? 'Yes, I’m sure — place order' : 'Yes, place order'}
            </button>
          )}
          <p className="mt-2 text-center text-[11px] text-white/35">Orders are placed only after you confirm. Confirmation ids expire in 10 min.</p>
        </>
      )}
    </motion.div>
  );
}

function TrackingPanel({ order, onCancel }: { order: Order; onCancel: () => void }) {
  const idx = STEPS.indexOf(order.status);
  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="glass overflow-hidden rounded-3xl">
      <div className="relative h-56 w-full">
        <TrackingScene status={order.status} progress={order.progress} restaurant={order.restaurant.name} />
        <div className="pointer-events-none absolute inset-x-3 top-3 flex justify-between text-[11px]">
          <span className="rounded-full bg-black/60 px-2.5 py-1 ring-1 ring-orange-400/40">🍳 {order.restaurant.name}</span>
          <span className="rounded-full bg-black/60 px-2.5 py-1 ring-1 ring-emerald-400/40">🏠 You</span>
        </div>
      </div>
      <div className="p-5">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">{STEP_LABEL[order.status] ?? order.status}</h2>
          <span className="text-xs text-white/50">#{order.order_id.slice(0, 8)} · {rupees(order.total)}</span>
        </div>
        {order.status !== 'CANCELLED' && (
          <>
            <div className="mt-3 flex gap-1.5">
              {STEPS.map((s, i) => (
                <div key={s} className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                  <motion.div className="h-full bg-gradient-to-r from-orange-400 to-rose-500" initial={false} animate={{ width: i <= idx ? '100%' : '0%' }} transition={{ duration: 0.8 }} />
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs text-white/55">{order.status === 'DELIVERED' ? 'Delivered — enjoy!' : `About ${order.eta_remaining_minutes} min to go · ${order.items.map((i) => `${i.qty}× ${i.name}`).join(', ')}`}</p>
          </>
        )}
        {order.cancellable && (
          <button onClick={onCancel} className="mt-3 text-xs text-rose-300 hover:text-rose-200">Cancel order</button>
        )}
      </div>
    </motion.div>
  );
}
