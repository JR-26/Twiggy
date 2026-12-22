'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { motion } from 'motion/react';
import { ShieldCheck, Bot, Radar, Mic, Languages, PlugZap } from 'lucide-react';
import { Nav, useMe } from '@/components/ui/Nav';

const FoodScene = dynamic(() => import('@/components/three/FoodScene'), { ssr: false, loading: () => <div className="h-full w-full" /> });

const features = [
  { icon: ShieldCheck, title: 'Guardrails in code', body: 'Allergens, diet and budget are enforced by the server — not just the prompt. Injected restaurant text is quarantined.' },
  { icon: PlugZap, title: 'MCP for every assistant', body: 'Claude, ChatGPT, Gemini, Cursor: connect to /mcp with a bearer token and order with the same safe tools Genie uses.' },
  { icon: Bot, title: 'Asks before it acts', body: 'One clarifying question when you’re vague. A cart preview every time. Nothing is ordered until you say “yes”.' },
  { icon: Radar, title: 'Live 3D tracking', body: 'Watch your order go from kitchen to doorstep, streamed into the chat in real time.' },
  { icon: Mic, title: 'Voice ordering', body: 'Tap the mic and just say it. Genie can read replies out loud too.' },
  { icon: Languages, title: 'Hinglish ready', body: '“Kuch teekha chahiye 250 ke andar” works. So does “haan, kar do”.' },
];

export default function Home() {
  const me = useMe();
  return (
    <main className="aurora relative min-h-screen overflow-x-hidden">
      <div className="absolute inset-0 h-screen">
        <FoodScene />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-[#fbf1dc]" />
      </div>
      <div className="relative z-10">
        <Nav me={me} />
        <section className="mx-auto flex min-h-[86vh] max-w-7xl flex-col justify-end px-6 pb-16 sm:justify-center sm:pb-0">
          <motion.div initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.9, ease: 'easeOut' }} className="max-w-2xl">
            <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-kumkum/25 bg-[#fff8e8]/80 px-3 py-1 text-xs text-kumkum backdrop-blur">
              <span className="relative flex h-2 w-2"><span className="pulse-ring absolute h-2 w-2 rounded-full bg-mor" /><span className="h-2 w-2 rounded-full bg-mor" /></span>
              Delivering in Bengaluru · Mumbai · Delhi · Hyderabad · Chennai · Pune
            </p>
            <p className="font-deva text-2xl text-kumkum">बस बोलिए, खाना हाज़िर है</p>
            <h1 className="mt-1 text-5xl font-semibold leading-[1.02] tracking-tight sm:text-7xl">
              Just say it.
              <br />
              <span className="glow-text">Genie serves it.</span>
            </h1>
            <p className="mt-5 max-w-xl text-lg text-white/75">
              “Something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian.” Genie gets it right — safely, every time — here or in any MCP-capable assistant.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href={me ? '/genie' : '/signup'} className="btn-primary rounded-full px-6 py-3 font-medium">
                {me ? 'Talk to Genie' : 'Start ordering'} →
              </Link>
              <Link href="/connect" className="glass rounded-full px-6 py-3 font-medium text-kumkum hover:text-kumkum">
                Connect your AI assistant
              </Link>
            </div>
          </motion.div>
        </section>
        <div className="divider-motif mx-auto mb-10 max-w-5xl" />
        <section className="mx-auto grid max-w-7xl gap-4 px-6 pb-24 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((f, i) => (
            <motion.div
              key={f.title}
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-60px' }}
              transition={{ delay: i * 0.06, duration: 0.6 }}
              whileHover={{ y: -6, rotateX: 4, rotateY: -4 }}
              style={{ transformPerspective: 900 }}
              className="glass rounded-3xl p-6"
            >
              <f.icon className="mb-4 text-kumkum" size={26} />
              <h3 className="text-lg font-semibold">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-white/70">{f.body}</p>
            </motion.div>
          ))}
        </section>
        <div className="toran" />
        <footer className="py-8 text-center text-xs text-white/55">Twiggy Genie · MCP endpoint at <code className="text-kumkum">/mcp</code> · built for India AI Open · <span className="font-deva">स्वाद अपना, सुरक्षा हमारी</span></footer>
      </div>
    </main>
  );
}
