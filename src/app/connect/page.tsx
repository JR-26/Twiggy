'use client';

import { useSyncExternalStore } from 'react';
import { motion } from 'motion/react';
import { Nav, useMe } from '@/components/ui/Nav';

const noopSubscribe = () => () => {};

const TOOLS = [
  ['get_profile', 'Diet, allergens, city, address and default budget of the token’s user'],
  ['search_restaurants', 'Open restaurants in the user’s city; unsafe dishes pre-filtered; ETA = prep + travel'],
  ['get_menu', 'Menu for a restaurant (e.g. R001), only dishes safe for the user by default'],
  ['add_to_cart', 'Add a dish (e.g. D0001); rejects allergen/diet conflicts and closed restaurants'],
  ['update_cart_item / clear_cart', 'Multi-turn edits: “make it two”, remove, clear'],
  ['view_cart', 'Items, totals, ETA'],
  ['preview_order', 'Returns a single-use confirmation_id (10 min) bound to this exact cart'],
  ['place_order', 'Requires that confirmation_id; > ₹2,000 or over budget needs user_reconfirmed=true'],
  ['track_order / cancel_order', 'PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED'],
  ['list_orders / get_usual_orders', 'History and “your usual”'],
];

function Code({ children }: { children: string }) {
  return <pre className="overflow-x-auto rounded-2xl border border-white/10 bg-black/50 p-4 text-[12px] leading-relaxed text-orange-50/90">{children}</pre>;
}

export default function ConnectPage() {
  const me = useMe();
  const origin = useSyncExternalStore(noopSubscribe, () => window.location.origin, () => 'https://your-app');
  return (
    <main className="aurora min-h-screen">
      <Nav me={me} />
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="mx-auto max-w-4xl space-y-8 px-4 py-8 sm:px-6">
        <header>
          <h1 className="text-4xl font-semibold tracking-tight">Connect any AI assistant to <span className="glow-text">Twiggy</span></h1>
          <p className="mt-3 text-white/65">Remote MCP server over Streamable HTTP at <code className="text-orange-200">{origin}/mcp</code>, authenticated per user with a bearer token. Supports MCP 2026-07-28 (stateless) and 2025-era clients.</p>
        </header>
        <section className="glass space-y-3 rounded-3xl p-6">
          <h2 className="text-xl font-semibold">1 · Get a token</h2>
          <p className="text-sm text-white/60">Signed-in users: Profile → Generate new token. For automated tests, create a fresh user with a profile:</p>
          <Code>{`curl -X POST ${origin}/api/eval/token \\
  -H "Content-Type: application/json" \\
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# → {"token":"twg_..."}`}</Code>
        </section>
        <section className="glass space-y-3 rounded-3xl p-6">
          <h2 className="text-xl font-semibold">2 · Add the server to your client</h2>
          <p className="text-sm text-white/60"><b>MCP Inspector:</b> <code>npx @modelcontextprotocol/inspector</code> → Transport “Streamable HTTP”, URL <code>{origin}/mcp</code>, header <code>Authorization: Bearer twg_…</code></p>
          <p className="text-sm text-white/60"><b>Cursor / VS Code</b> (<code>mcp.json</code>):</p>
          <Code>{JSON.stringify({ mcpServers: { twiggy: { url: `${origin}/mcp`, headers: { Authorization: 'Bearer twg_...' } } } }, null, 2)}</Code>
          <p className="text-sm text-white/60"><b>Claude Desktop</b> (<code>claude_desktop_config.json</code>):</p>
          <Code>{JSON.stringify({ mcpServers: { twiggy: { command: 'npx', args: ['-y', 'mcp-remote', `${origin}/mcp`, '--header', 'Authorization:${TWIGGY_TOKEN}'], env: { TWIGGY_TOKEN: 'Bearer twg_...' } } } }, null, 2)}</Code>
        </section>
        <section className="glass rounded-3xl p-6">
          <h2 className="mb-4 text-xl font-semibold">3 · Tools</h2>
          <div className="grid gap-2">
            {TOOLS.map(([n, d]) => (
              <div key={n} className="flex flex-col gap-1 rounded-xl bg-white/[0.04] p-3 sm:flex-row sm:items-center sm:gap-4">
                <code className="w-64 shrink-0 text-orange-200">{n}</code>
                <span className="text-sm text-white/65">{d}</span>
              </div>
            ))}
          </div>
        </section>
      </motion.div>
    </main>
  );
}
