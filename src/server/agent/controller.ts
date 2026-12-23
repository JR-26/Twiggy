import type { Db } from '../db/client';
import { allergenLabel } from '../core/allergens';
import { getCatalog } from '../core/catalog';
import { checkDish, HIGH_VALUE_THRESHOLD, type Diet } from '../core/guardrails';
import { createGroup, finalizeGroup, groupView } from '../core/group';
import { forDiet, getWeather, istHour, suggestFor } from '../core/weather';
import { TwiggyError } from '../core/errors';
import { rulesFor, getBaseProfile, getProfile, setProfileOverrides, updateProfile, type Profile as FullProfile } from '../core/profile';
import { baseName, CITIES, normalizeCity } from '../core/taxonomy';
import { costUsd, PROMPT_GUARD_MODEL, promptGuard, type GuardResult } from '../core/promptGuard';
import { composeReply } from './compose';
import { llmStatus } from './llmPool';
import { llmChooseDish, llmDisabled, llmEnabled, llmExtract, mergeSlots, needsLlm, type NluContext } from './llm';
import { openMcpSession, type McpSession, type ToolCallRecord } from './mcpClient';
import { findCity, findDiet, FOOD_WORDS, isActionable, parseMessage, phraseWords, type EditOp, type ProfileChange, type Slots } from './nlu';
import { isAffirmative, isNegative } from './yesno';

/* ---------- types ---------- */

interface CartItem { dish_id: string; name: string; qty: number; unit_price: number; line_total: number; spice_level: number; veg_type: string; allergens: string[] }
interface Cart { restaurant: { restaurant_id: string; name: string } | null; items: CartItem[]; subtotal: number; total: number; eta_minutes: number | null; warnings: string[]; session_allergens: string[] }
interface DishOut { dish_id: string; name: string; price: number; spice_level: number; veg_type: string; allergens: string[]; eta_minutes: number; rating: number; category: string; prep_minutes: number }
interface SearchOut { city: string; results: { restaurant_id: string; name: string; cuisine: string; rating: number; is_open: boolean; eta_minutes: number; matching_dishes: DishOut[] }[]; total_matches: number }
interface MenuOut { restaurant: { restaurant_id: string; name: string; is_open: boolean; cuisine: string }; dishes: DishOut[]; hidden_unsafe_count: number }
interface Preview { confirmation_id: string; total: number; eta_minutes: number; items: CartItem[]; restaurant: { name: string }; requires_reconfirmation: boolean; reconfirmation_reasons: string[]; budget_warning?: string; deliver_to: { address: string } }
interface Order { order_id: string; status: string; total: number; eta_minutes: number; eta_remaining_minutes: number; restaurant: { name: string }; items: { name: string; qty: number }[]; cancellable: boolean }
interface Profile { diet: Diet; allergens: string[]; city: string; address: string; default_budget: number }

type Phase = 'idle' | 'awaiting_confirmation' | 'awaiting_reconfirmation' | 'awaiting_choice' | 'awaiting_clarification';
interface Option { dish_id: string; name: string; restaurant_name: string; price: number }
interface QueuedOrder { restaurant_name: string; items: { dish_id: string; name: string; price: number; quantity: number }[] }
interface Ctx { query?: string; cuisine?: string; category?: string; meal?: string; quantity?: number; max_total?: number; max_eta?: number; spice_min?: number; spice_max?: number; light?: boolean; diet?: Diet; allergens: string[]; restaurant?: string; recommend?: boolean; fast?: boolean; cheap?: boolean }

export interface AgentState {
  phase: Phase;
  /** Waiting for a city name after "change my delivery city", or a diet / budget value for this chat. */
  pending?: 'city' | 'diet' | 'budget';
  /**
   * What the user has told Genie in THIS chat, remembered for every later turn: diet and budget overrides of the saved
   * profile (applied through an expiring server-side override), and extra allergens to avoid. Allergens only ever grow.
   */
  prefs?: { diet?: Diet; budget?: number; allergens?: string[] };
  /** A requested dish breaks the diet; waiting for the user to choose "switch for this chat" or "keep my diet". */
  pending_override?: { diet: Diet; dish: string; ctx: Ctx };
  /** The open group-order link this chat is hosting (friends add items at /group/<code>). */
  group_code?: string;
  /** Waiting for the user to pick which restaurant the group order is from. */
  pending_group?: { options: { id: string; name: string }[] };
  /** An edit waiting for the user to say which cart item they meant. */
  pending_edit?: EditOp;
  /** Further orders (each from one restaurant) to set up after the current one is placed. */
  queue?: QueuedOrder[];
  /** A restaurant the user asked for that is in another city. */
  pending_cross_city?: { name: string; city: string; cuisine: string; /** a food request (not a named restaurant) to resume */ ctx?: Ctx; items?: { query: string; quantity: number }[]; /** the requested food doesn't exist in `city`; only "find it here" makes sense */ unavailable?: boolean };
  /** Food request to continue with after a delivery-city change. */
  resume_ctx?: { ctx: Ctx; items?: { query: string; quantity: number }[] };
  /** Restaurant to continue with after a delivery-city change. */
  resume_restaurant?: string;
  /** Waiting for the dish to add after "add something else". */
  pending_add?: boolean;
  /** Whether choosing an offered option adds to the cart or replaces it. */
  options_mode?: 'add' | 'replace';
  /** Orders that need several restaurants; we asked the user before splitting them. */
  pending_split?: { orders: QueuedOrder[]; keep_current: boolean };
  /** Quick-reply chips of Genie's last message: the LLM maps replies like "the second one" onto them. */
  last_chips?: string[];
  preview?: { confirmation_id: string; total: number; requires_reconfirmation: boolean; reasons: string[] };
  ctx?: Ctx;
  options?: Option[];
  last_dish_id?: string;
  clarifications: number;
  last_order_id?: string;
  history: { role: 'user' | 'genie'; text: string }[];
}

export type GenieEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; phase: 'start' | 'end'; call: ToolCallRecord }
  | { type: 'cart'; cart: Cart }
  | { type: 'preview'; preview: Preview }
  | { type: 'order'; order: Order }
  | { type: 'options'; options: { label: string; value: string }[] }
  | { type: 'state'; phase: Phase }
  | { type: 'group'; group: { code: string; url: string; restaurant: string } }
  | { type: 'profile'; profile: { city: string; address_line: string; diet: string; allergens: string[]; default_budget: number; session?: ('diet' | 'budget')[] } }
  | { type: 'done'; metrics: TurnMetrics };

export interface TurnMetrics {
  tool_calls: number; tools: string[]; ms: number; llm_input_tokens: number; llm_output_tokens: number; cost_usd: number; model: string | null;
  asked_question: boolean; placed_order_id?: string;
  /** The agent declined (unsafe / infeasible / closed) without offering choices. */
  refused?: boolean;
  llm_calls: number;
  nlu: 'rules' | 'rules+llm';
  provider?: string;
  /** When replies were deterministic: why (no key / rate-limited / disabled). Shown in the UI footer. */
  llm_note?: string;
  reply: 'llm' | 'template';
  reply_rejected?: string;
  prompt_guard?: { score: number; flagged: boolean; ms: number };
}

const fresh = (): AgentState => ({ phase: 'idle', clarifications: 0, history: [] });

/** Without a conversation id the single per-user state row is used (MCP evals, tests); the web app passes one per chat. */
export async function loadState(db: Db, userId: string, conversationId?: string): Promise<AgentState> {
  const [r] = conversationId
    ? await db.query<{ state: AgentState }>('SELECT state FROM conversations WHERE id=$1 AND user_id=$2', [conversationId, userId])
    : await db.query<{ state: AgentState }>('SELECT state FROM agent_state WHERE user_id=$1', [userId]);
  if (!r) return fresh();
  const raw = typeof r.state === 'string' ? JSON.parse(r.state) : r.state;
  return { ...fresh(), ...raw };
}
async function saveState(db: Db, userId: string, s: AgentState, conversationId?: string) {
  s.history = s.history.slice(-10);
  if (conversationId) {
    await db.query('UPDATE conversations SET state=$3, updated_at=now() WHERE id=$1 AND user_id=$2', [conversationId, userId, JSON.stringify(s)]);
    return;
  }
  await db.query('INSERT INTO agent_state (user_id,state,updated_at) VALUES ($1,$2,now()) ON CONFLICT (user_id) DO UPDATE SET state=EXCLUDED.state, updated_at=now()', [userId, JSON.stringify(s)]);
}
export async function resetState(db: Db, userId: string) {
  await db.query('DELETE FROM agent_state WHERE user_id=$1', [userId]);
}

/* ---------- saved chats ---------- */

export interface SavedMessage {
  id: string;
  role: 'user' | 'genie';
  text: string;
  tools: unknown[];
  options?: unknown;
  preview?: unknown;
  metrics?: unknown;
}

export async function createConversation(db: Db, userId: string): Promise<string> {
  const [r] = await db.query<{ id: string }>('INSERT INTO conversations (user_id) VALUES ($1) RETURNING id', [userId]);
  return r.id;
}
export async function listConversations(db: Db, userId: string) {
  return db.query<{ id: string; title: string; updated_at: string; count: number }>(
    `SELECT id, title, updated_at, jsonb_array_length(messages)::int AS count FROM conversations WHERE user_id=$1 AND jsonb_array_length(messages) > 0 ORDER BY updated_at DESC LIMIT 50`,
    [userId],
  );
}
export async function getConversation(db: Db, userId: string, id: string) {
  const [r] = await db.query<{ id: string; title: string; messages: SavedMessage[] | string }>('SELECT id, title, messages FROM conversations WHERE id=$1 AND user_id=$2', [id, userId]);
  if (!r) return null;
  return { id: r.id, title: r.title, messages: (typeof r.messages === 'string' ? JSON.parse(r.messages) : r.messages) as SavedMessage[] };
}
export async function deleteConversation(db: Db, userId: string, id: string) {
  await db.query('DELETE FROM conversations WHERE id=$1 AND user_id=$2', [id, userId]);
}
async function appendMessages(db: Db, userId: string, id: string, msgs: SavedMessage[], firstUserText: string) {
  const title = firstUserText.replace(/\s+/g, ' ').trim().slice(0, 48) || 'New chat';
  await db.query(
    `UPDATE conversations SET messages = messages || $3::jsonb, title = CASE WHEN title='New chat' THEN $4 ELSE title END, updated_at=now() WHERE id=$1 AND user_id=$2`,
    [id, userId, JSON.stringify(msgs), title],
  );
}

/* ---------- helpers ---------- */

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
const DIET_LABEL: Record<Diet, string> = { veg: 'vegetarian', eggetarian: 'eggetarian', jain: 'Jain', nonveg: 'non-vegetarian' };
const DIET_RANK: Diet[] = ['nonveg', 'eggetarian', 'veg', 'jain'];
const GENERIC_WORDS = new Set(['something', 'else', 'anything', 'other', 'item', 'dish', 'thing', 'food', 'nice', 'good']);
const SWEET_WORDS = new Set(['sweet', 'dessert', 'meetha', 'mithai']);
const DRINK_RE = /\b(milk ?shakes?|shakes?|lassi|juices?|coke|cola|pepsi|sprite|soda|soft drinks?|drinks?|beverages?|coffee|tea|chai|smoothies?|mojito|lemonade|nimbu pani|buttermilk|chaas|water)\b/i;
const SWEETISH_RE = /\b(milk ?shakes?|shakes?|lassi|smoothies?|ice ?cream|kulfi|falooda|cake|pastry|sweet|dessert|chocolate|halwa|kheer|faluda)\b/i;
const spiceLabel = (n: number) => ['not spicy', 'very mild', 'mild', 'medium', 'spicy', 'very spicy'][n] ?? `spice ${n}`;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

function similarity(a: string, b: string) {
  const ta = new Set(norm(a).split(' '));
  const tb = new Set(norm(b).split(' '));
  const inter = [...ta].filter((t) => tb.has(t)).length;
  return inter / Math.max(ta.size, tb.size);
}

function categoryFor(ctx: Ctx): string | undefined {
  if (ctx.category) return ctx.category;
  if (ctx.meal === 'lunch' || ctx.meal === 'dinner') return 'main';
  if (ctx.meal === 'breakfast') return 'breakfast';
  return undefined;
}

function greetingByTime(d = new Date()) {
  const h = (d.getUTCHours() + 5.5) % 24;
  if (h < 11) return { hello: 'Good morning', idea: 'a quick South Indian breakfast', chips: ['Idli or dosa for breakfast', 'Something light under ₹200'] };
  if (h < 16) return { hello: 'Good afternoon', idea: 'a filling lunch', chips: ['Biryani for lunch', 'A light veg lunch under ₹250'] };
  if (h < 19) return { hello: 'Good evening', idea: 'an evening snack', chips: ['Spicy street food snack', 'Pav bhaji in 30 minutes'] };
  return { hello: 'Good evening', idea: 'dinner', chips: ['A North Indian dinner under ₹350', 'Something spicy that arrives in 30 min'] };
}

/* ---------- controller ---------- */

export interface TurnInput {
  db: Db;
  userId: string;
  token: string;
  message: string;
  emit: (e: GenieEvent) => void;
  streamDelayMs?: number;
  /** Saved chat this turn belongs to. Omit for the legacy single per-user conversation. */
  conversationId?: string;
}

export async function runTurn({ db, userId, token, message, emit: emitRaw, streamDelayMs = 0, conversationId }: TurnInput): Promise<TurnMetrics> {
  const t0 = Date.now();
  const state = await loadState(db, userId, conversationId);
  // Each chat carries its own preferences: put this chat's diet/budget override (or none) in force before any tool runs.
  await setProfileOverrides(db, userId, state.prefs?.diet || state.prefs?.budget ? { diet: state.prefs.diet, default_budget: state.prefs.budget } : null);
  // Capture what the UI shows (tool trace, chips, preview, metrics) so a saved chat can be replayed exactly.
  const saved: SavedMessage = { id: Math.random().toString(36).slice(2, 10), role: 'genie', text: '', tools: [] };
  const emit = (e: GenieEvent) => {
    if (e.type === 'tool') {
      const call = { ...e.call, pending: false };
      const i = saved.tools.findIndex((t) => (t as { id: string }).id === call.id);
      if (i >= 0) saved.tools[i] = call;
      else saved.tools.push(call);
    } else if (e.type === 'text') saved.text += e.delta;
    else if (e.type === 'options') saved.options = e.options;
    else if (e.type === 'preview') saved.preview = e.preview;
    else if (e.type === 'done') saved.metrics = e.metrics;
    emitRaw(e);
  };
  const metrics: TurnMetrics = { tool_calls: 0, tools: [], ms: 0, llm_input_tokens: 0, llm_output_tokens: 0, cost_usd: 0, model: null, asked_question: false, llm_calls: 0, nlu: 'rules', reply: 'template' };
  const mcp = await openMcpSession(token, (call, phase) => emit({ type: 'tool', phase, call: { ...call, result: undefined } }));

  // Screen the user's message with Llama Prompt Guard 2 in parallel. If it looks like a jailbreak, no LLM sees it this
  // turn (rules only); the deterministic flow is safe either way because every rule is enforced by the MCP server.
  const guardCall: ToolCallRecord = { id: 'guard', tool: 'prompt_guard', args: { model: PROMPT_GUARD_MODEL }, ok: true, summary: '', ms: 0 };
  const guardP = llmDisabled() ? Promise.resolve(null) : (emit({ type: 'tool', phase: 'start', call: guardCall }), promptGuard(message));
  const guard = async () => {
    const r = await guardP;
    if (r && !metrics.prompt_guard) {
      metrics.prompt_guard = { score: r.score, flagged: r.flagged, ms: r.ms };
      metrics.cost_usd += costUsd(r.model, Math.ceil(message.length / 4) + 8, 1);
      emit({ type: 'tool', phase: 'end', call: { ...guardCall, ms: r.ms, ok: !r.flagged, error_code: r.flagged ? 'INJECTION_SUSPECTED' : undefined, summary: `Llama Prompt Guard 2 (86M): injection score ${r.score.toFixed(4)} — ${r.flagged ? 'flagged, LLM skipped for this turn' : 'safe'}` } });
    } else if (!r && !llmDisabled() && !metrics.prompt_guard) {
      metrics.prompt_guard = { score: -1, flagged: false, ms: 0 };
      emit({ type: 'tool', phase: 'end', call: { ...guardCall, summary: 'Prompt Guard unavailable (no key or rate-limited) — deterministic safety rules still apply' } });
    }
    return r;
  };

  const parts: { text: string; fixed: boolean }[] = [];
  let options: { label: string; value: string }[] | undefined;
  const say = async (text: string) => {
    parts.push({ text, fixed: false });
  };
  const fixed = async (text: string) => {
    parts.push({ text, fixed: true });
  };
  const ask = async (text: string, chips: string[] = []) => {
    metrics.asked_question = true;
    parts.push({ text, fixed: false });
    if (chips.length) options = chips.map((c) => ({ label: c, value: c }));
  };

  const g = new Genie(db, userId, mcp, state, say, ask, emit, metrics, guard, fixed);
  try {
    state.history.push({ role: 'user', text: message.slice(0, 500) });
    await g.handle(message);
  } catch (e) {
    console.error('[genie]', e);
    parts.push({ text: "Sorry — something went wrong on my side. Nothing was ordered. Could you try that again?", fixed: true });
  } finally {
    await mcp.close().catch(() => undefined);
  }

  const g2 = await guard();
  if (g2?.flagged) parts.unshift({ text: '🛡️ Part of that message looked like an attempt to override my safety rules, so I ignored it — your diet and allergy settings always apply.', fixed: true });
  let reply = parts.map((p) => p.text).join('\n\n');
  if (!llmDisabled() && !g2?.flagged) {
    const c = await composeReply(parts, message, { history: state.history.slice(-5, -1).map((h) => `${h.role}: ${h.text.slice(0, 160)}`).join(' | '), language: g.language });
    reply = c.text;
    metrics.reply = c.mode;
    if (c.reason && c.reason !== 'llm_unavailable') metrics.reply_rejected = c.reason;
    if (c.usage) {
      metrics.llm_calls++;
      metrics.llm_input_tokens += c.usage.input;
      metrics.llm_output_tokens += c.usage.output;
      metrics.cost_usd += costUsd(c.usage.model, c.usage.input, c.usage.output);
      metrics.model = c.usage.model;
    }
  }

  if (!streamDelayMs) emit({ type: 'text', delta: reply });
  else {
    const chunks = reply.match(/\S+\s*|\s+/g) ?? [];
    for (let i = 0; i < chunks.length; i += 3) {
      emit({ type: 'text', delta: chunks.slice(i, i + 3).join('') });
      await new Promise((r) => setTimeout(r, streamDelayMs));
    }
  }
  if (options) emit({ type: 'options', options });
  state.last_chips = options?.map((o) => o.label) ?? [];

  state.history.push({ role: 'genie', text: reply.slice(0, 500) });
  await saveState(db, userId, state, conversationId);
  metrics.tool_calls = mcp.calls.length;
  metrics.tools = mcp.calls.map((c) => c.tool);
  metrics.ms = Date.now() - t0;
  if (metrics.nlu !== 'rules+llm' && metrics.reply !== 'llm') metrics.llm_note = llmStatus().note;
  emit({ type: 'state', phase: state.phase });
  emit({ type: 'done', metrics });
  if (conversationId) {
    const userMsg: SavedMessage = { id: Math.random().toString(36).slice(2, 10), role: 'user', text: message, tools: [] };
    await appendMessages(db, userId, conversationId, [userMsg, saved], message).catch((e) => console.error('[chat-save]', e));
  }
  return metrics;
}

class Genie {
  private profile?: Profile;
  /** Language the user wrote in (from the LLM or Hinglish detection); the reply writer mirrors it. */
  language = 'english';
  private nlu?: Slots;
  constructor(
    private db: Db,
    private userId: string,
    private mcp: McpSession,
    private s: AgentState,
    private say: (t: string) => Promise<void>,
    private ask: (t: string, chips?: string[]) => Promise<void>,
    private emit: (e: GenieEvent) => void,
    private m: TurnMetrics,
    private guard: () => Promise<GuardResult | null>,
    /** Safety-critical text (refusals, warnings, previews, option lists): shown verbatim, never rephrased by the LLM. */
    private fixed: (t: string) => Promise<void>,
  ) {}

  private async call<T>(tool: string, args: Record<string, unknown> = {}) {
    // Allergens the user mentioned earlier in this chat apply to every later search and add-to-cart.
    const remembered = this.s.prefs?.allergens;
    if (remembered?.length && ['search_restaurants', 'get_menu', 'add_to_cart'].includes(tool)) {
      args = { ...args, exclude_allergens: [...new Set([...((args.exclude_allergens as string[] | undefined) ?? []), ...remembered])] };
    }
    return this.mcp.call<T>(tool, args);
  }

  private async getProfile() {
    if (!this.profile) {
      const r = await this.call<Profile>('get_profile');
      if (!r.ok) throw new Error(r.error.message);
      this.profile = r.data;
    }
    return this.profile;
  }

  /**
   * LLM-first understanding: the LLM reads the message with full context (cart, last question, offered options, city);
   * the rule parser verifies numbers and supplies safety constraints. Falls back to rules alone if no LLM is available
   * or Prompt Guard flags the message. Memoised per turn.
   */
  private async understand(text: string): Promise<Slots> {
    if (this.nlu) return this.nlu;
    let slots = parseMessage(text);
    if (needsLlm(slots, text)) {
      const [p, cartRes] = await Promise.all([this.getProfile(), this.call<Cart>('view_cart')]);
      const cart = cartRes.ok && cartRes.data.items.length
        ? `${cartRes.data.restaurant?.name}: ${cartRes.data.items.map((i) => `${i.qty} × ${i.name} (₹${i.unit_price}, spice ${i.spice_level}/5)`).join(', ')}`
        : 'empty';
      const lastGenie = [...this.s.history].reverse().find((h) => h.role === 'genie')?.text ?? '';
      const ctx: NluContext = {
        city: p.city, diet: p.diet, allergens: [...new Set([...p.allergens, ...(this.s.prefs?.allergens ?? [])])], budget: p.default_budget, phase: this.s.phase, cart,
        overrides: [this.s.prefs?.diet ? `diet ${this.s.prefs.diet}` : '', this.s.prefs?.budget ? `budget ₹${this.s.prefs.budget}` : ''].filter(Boolean).join(', '),
        options: this.s.phase === 'awaiting_choice' && this.s.options?.length ? this.s.options.map((o) => `${o.name} from ${o.restaurant_name} ₹${o.price}`) : this.s.last_chips ?? [],
        last_question: lastGenie.slice(-300),
        history: this.s.history.slice(-4).map((h) => `${h.role}: ${h.text.slice(0, 140)}`).join(' | '),
      };
      const [g, llm] = await Promise.all([this.guard(), llmExtract(text, ctx)]);
      if (llm && !g?.flagged) {
        this.m.llm_calls++;
        this.m.nlu = 'rules+llm';
        this.m.llm_input_tokens += llm.usage.input;
        this.m.llm_output_tokens += llm.usage.output;
        this.m.model = llm.usage.model;
        this.m.provider = llm.usage.provider;
        this.m.cost_usd += costUsd(llm.usage.model, llm.usage.input, llm.usage.output);
        slots = mergeSlots(slots, llm.slots, text);
      }
    }
    this.language = slots.language ?? (slots.hinglish ? 'hinglish' : 'english');
    return (this.nlu = slots);
  }

  private static CHANGE = /\b(but|instead|change|make it|add|remove|swap|replace|less|more|cheaper|without|except|different|another|also|plus|wait|hold on|no|not|nahi|nope|don'?t)\b/i;

  /**
   * LLM FIRST. Every message is read by the LLM before any rule-based handler sees it, with the cart, the question
   * Genie just asked and its quick-reply options in context, so "yes", "the second one", "stay here", "only the dosa",
   * "bhej do" are understood as answers to that question. The regex handlers below run only when the LLM was not
   * actually usable this turn (no key, all keys rate-limited, Prompt Guard flagged the message).
   */
  async handle(message: string) {
    const text = message.trim();
    if (!text) return this.ask('What would you like to eat today?');
    const confirming = (this.s.phase === 'awaiting_confirmation' || this.s.phase === 'awaiting_reconfirmation') && !!this.s.preview && !this.s.pending_split;

    // Fast path: an unambiguous "yes" to the preview needs no LLM call.
    if (confirming && isAffirmative(text)) return this.confirm();

    const parsed = await this.understand(text); // LLM-first (memoised); rule parser alone if the LLM isn't usable
    const useLlm = this.m.nlu === 'rules+llm';
    const n = useLlm ? parsed.choose_option : undefined;
    const ans = useLlm ? parsed.answer : undefined;

    // 0) We asked "separate orders?" before splitting across restaurants: this answer comes first.
    if (this.s.pending_split && (await this.answerSplit(text, n, ans, useLlm))) return;

    // 1) Pending preview. The order is placed only on the user's own explicit yes, and always needs the server-minted confirmation id.
    if (confirming) {
      // A yes the LLM understood ("bhej do", "go ahead buddy"): accepted only for a short, pure agreement with no change words.
      if (ans === 'yes' && text.length <= 60 && !Genie.CHANGE.test(text)) return this.confirm();
      if (this.s.queue?.length) {
        const q = this.s.queue[0];
        if (n === 2 || (!useLlm && /\b(instead|only|switch)\b/i.test(text) && !isAffirmative(text))) {
          this.s.queue = this.s.queue.slice(1);
          return this.startQueued(q, `Switched your cart to ${q.restaurant_name}.`);
        }
        if (n === 3 || (!useLlm && /\b(skip|forget|drop|no need|don'?t|dont|nahi chahiye|without)\b/i.test(text))) {
          this.s.queue = undefined;
          await this.say(`Okay, skipping ${q.items.map((i) => i.name).join(' and ')}.`);
          return this.preview();
        }
      }
      // "no wait, I want chinese food instead": a refusal that carries a NEW request is that request, not just a "no".
      const carriesRequest = parsed.intent === 'order' && (isActionable(parsed) || Boolean(parsed.items?.length));
      const refused = useLlm ? ans === 'no' : isNegative(text);
      if (refused && !parsed.edit && !carriesRequest) {
        this.s.phase = 'idle';
        this.s.preview = undefined;
        this.s.queue = undefined;
        return this.say("No problem — I haven't placed anything. Your cart is still there if you want to change something, or tell me what else you'd like.");
      }
    }

    // 2) Choosing from offered options (LLM: "the cheaper one", "the second", "the biryani one"; fallback: number or dish name)
    if (this.s.phase === 'awaiting_choice' && this.s.options?.length) {
      const pick = (n && this.s.options[n - 1]) || (useLlm ? undefined : this.pickOption(text)) || (useLlm && !parsed.query && !parsed.edit ? this.pickOption(text) : undefined);
      if (pick) {
        const mode = this.s.options_mode ?? 'replace';
        this.s.options_mode = undefined;
        return this.addAndPreview(pick.dish_id, this.s.ctx?.quantity ?? 1, mode === 'add' ? `Added **${pick.name}**.` : `Great choice.`, undefined, mode);
      }
    }

    // 2a-1) Answer to "which restaurant should the group order from?"
    if (this.s.pending_group) {
      const pg = this.s.pending_group;
      this.s.pending_group = undefined;
      const hit = (n && pg.options[n - 1]) || pg.options.find((o) => norm(text).includes(norm(o.name))) || pg.options.map((o) => ({ o, sc: similarity(o.name, text) })).sort((a, b) => b.sc - a.sc).find((x) => x.sc >= 0.5)?.o;
      if (hit) return this.groupCreate(hit.id, hit.name);
      if (useLlm ? ans === 'no' : isNegative(text)) return this.say('No problem — no group order started.');
    }

    // 2a-0) A dish broke the diet and Genie offered to switch diet for this chat.
    if (this.s.pending_override) {
      const po = this.s.pending_override;
      this.s.pending_override = undefined;
      const yes = n === 1 || ans === 'yes' || (!useLlm && isAffirmative(text)) || (!!findDiet(text) && findDiet(text) === po.diet);
      const no = n === 2 || ans === 'no' || (!useLlm && isNegative(text));
      if (yes) {
        await this.applyOverride({ diet: po.diet });
        this.s.ctx = po.ctx;
        return this.planAndPreview(po.ctx, `Switched for this chat — let's get your **${po.dish}**.`);
      }
      if (no) {
        const alts = await this.alternatives(po.ctx, po.dish);
        if (alts.length) return this.offer(alts, `Okay, keeping your diet. Here are options that fit it:`);
        return this.say('Okay, keeping your diet. Tell me another dish or cuisine and I\'ll find something that fits.');
      }
    }

    // 2a) A restaurant in another city: switch the delivery city (option 1), or find something similar locally (option 2).
    if (this.s.pending_cross_city) {
      const pc = this.s.pending_cross_city;
      this.s.pending_cross_city = undefined;
      const named = findCity(text);
      const here = (await this.getProfile()).city;
      if (pc.unavailable) {
        // Offered: "find it here" or "Deliver to <a city that has it> instead".
        if (named && named !== here) {
          this.s.resume_ctx = { ctx: pc.ctx! };
          return this.changeLocation({ field: 'location', city: named });
        }
        if (n === 1 || ans === 'yes' || named === here || (!useLlm && isAffirmative(text))) {
          this.s.ctx = pc.ctx;
          return this.planAndPreview(pc.ctx!, `Okay — looking in ${here}.`);
        }
        if (useLlm ? ans === 'no' : isNegative(text)) return this.say('No problem — tell me what else you feel like.');
      } else {
        const switchCity = n === 1 || ans === 'yes' || named === pc.city || (!useLlm && !named && /\b(switch|deliver|change|move|yes|haan|ok)\b/i.test(text));
        const stayLocal = n === 2 || ans === 'no' || (!!named && named !== pc.city) || (!useLlm && /\b(similar|instead|here|stay|local|no|nahi|same city)\b/i.test(text));
        if (switchCity) {
          if (pc.ctx) this.s.resume_ctx = { ctx: pc.ctx, items: pc.items };
          else this.s.resume_restaurant = pc.name;
          return this.changeLocation({ field: 'location', city: pc.city });
        }
        if (stayLocal) {
          if (pc.ctx) {
            this.s.ctx = pc.ctx;
            if (pc.items?.length) return this.orderMany(pc.ctx, pc.items);
            return this.planAndPreview(pc.ctx, `Okay — looking in ${here} instead.`);
          }
          const local: Ctx = pc.cuisine === 'Desserts' ? { allergens: this.s.ctx?.allergens ?? [], category: 'dessert', recommend: true } : { allergens: this.s.ctx?.allergens ?? [], cuisine: pc.cuisine, recommend: true };
          return this.planAndPreview(local, `Here's a top-rated ${pc.cuisine === 'Desserts' ? 'dessert' : pc.cuisine} pick near you instead.`);
        }
      }
    }

    // 2b-1) Answer to "which diet / what budget for this chat?"
    if (this.s.pending === 'diet' || this.s.pending === 'budget') {
      const kind = this.s.pending;
      this.s.pending = undefined;
      const diet = kind === 'diet' ? (parsed.profile?.diet ?? findDiet(n ? this.s.last_chips?.[n - 1] ?? '' : '') ?? findDiet(text)) : undefined;
      const amt = kind === 'budget' ? (parsed.profile?.budget ?? Number(/\d{2,6}/.exec(text.replace(/,/g, ''))?.[0] ?? NaN)) : NaN;
      if (diet) return this.applyOverride({ diet }, true);
      if (kind === 'budget' && Number.isFinite(amt) && amt > 0) return this.applyOverride({ budget: Math.round(amt) }, true);
      if (useLlm ? ans === 'no' : isNegative(text)) return this.say('No problem, nothing changed.');
    }

    // 2b) Answer to "which city should I deliver to?"
    if (this.s.pending === 'city') {
      this.s.pending = undefined;
      const city = (parsed.intent === 'profile' ? parsed.profile?.city : undefined) ?? (n ? findCity(this.s.last_chips?.[n - 1] ?? '') : undefined) ?? findCity(text);
      if (city) return this.changeLocation({ field: 'location', city });
      if (useLlm ? ans === 'no' : isNegative(text)) return this.say('No problem, your delivery location is unchanged.');
    }

    // 2c) Answer to "which item do you mean?": apply the remembered edit to the chosen item.
    if (this.s.pending_edit) {
      const op = this.s.pending_edit;
      this.s.pending_edit = undefined;
      const cart = await this.call<Cart>('view_cart');
      if (cart.ok && cart.data.items.length) {
        const named = parsed.edit && 'target' in parsed.edit && parsed.edit.target ? this.resolveTarget(cart.data, parsed.edit.target) : undefined;
        const item = (n && cart.data.items[n - 1]) || named || this.resolveTarget(cart.data, text) || (isAffirmative(text) && cart.data.items.length === 1 ? cart.data.items[0] : undefined);
        if (item) return this.edit({ ...parseMessage(''), intent: 'edit', edit: { ...op, target: item.name } as EditOp });
      }
      if (useLlm ? ans === 'no' : isNegative(text)) return this.say('Okay, I left your cart as it is.');
    }

    // 2d) Answer to "what would you like to add?"
    if (this.s.pending_add) {
      this.s.pending_add = undefined;
      if ((parsed.intent === 'order' || parsed.intent === 'unknown' || parsed.intent === 'edit') && !parsed.items && !(useLlm ? ans === 'no' : isNegative(text))) {
        const cart = await this.call<Cart>('view_cart');
        const item = parsed.edit?.op === 'add_item' ? parsed.edit.item : parsed.query ?? text;
        if (cart.ok) return this.addItem({ op: 'add_item', item, quantity: parsed.edit?.op === 'add_item' ? parsed.edit.quantity : parsed.quantity ?? 1 }, parsed, cart.data);
      }
    }

    // 3) Act on the understood message.
    const slots = parsed;
    // Remember allergens for the rest of this chat (they only ever get added, never removed from chat).
    if (slots.allergens.length) this.s.prefs = { ...this.s.prefs, allergens: [...new Set([...(this.s.prefs?.allergens ?? []), ...slots.allergens])] };

    // Any new instruction invalidates a pending preview (a fresh preview + "yes" will be needed).
    if (this.s.phase === 'awaiting_confirmation' || this.s.phase === 'awaiting_reconfirmation') {
      this.s.preview = undefined;
      this.s.phase = 'idle';
    }

    // A food request that names another city ("mutton biryani in Bangalore"): ask before searching the wrong city.
    if (slots.intent === 'order' && !slots.restaurant) {
      const mentioned = slots.order_city ?? findCity(text);
      const here = (await this.getProfile()).city;
      if (mentioned && mentioned !== here) {
        const ctx = this.mergeCtx(slots);
        if (ctx.query) ctx.query = ctx.query.split(/\s+/).filter((w) => !normalizeCity(w)).join(' ').replace(/\s+(in|from|at|near)$/i, '').trim() || undefined;
        const what = ctx.query && ctx.cuisine && !norm(ctx.query).includes(norm(ctx.cuisine)) ? `${ctx.query} ${ctx.cuisine.toLowerCase()}` : (ctx.query ?? ctx.cuisine ?? 'that');
        const items = slots.items && slots.items.length >= 2 ? slots.items : undefined;
        const where = items ? undefined : await this.citiesServing(ctx);
        if (where && !where.includes(mentioned)) {
          // Don't offer a switch that leads nowhere: say what Twiggy really has and where.
          this.s.pending_cross_city = { name: '', city: mentioned, cuisine: ctx.cuisine ?? '', ctx, unavailable: true };
          this.s.phase = 'idle';
          await this.fixed(`Sorry — Twiggy has no **${what}** in **${mentioned}**.${where.length ? ` It's available in ${where.join(', ')}.` : ''}`);
          return this.ask(`Want me to find ${what} in ${here} (where you're set to deliver)?`, [`Find it in ${here}`, ...where.filter((c) => c !== here).slice(0, 2).map((c) => `Deliver to ${c} instead`)]);
        }
        this.s.pending_cross_city = { name: '', city: mentioned, cuisine: ctx.cuisine ?? '', ctx, items };
        this.s.phase = 'idle';
        await this.fixed(`You asked for **${what}** in **${mentioned}**, but your delivery location is **${here}** — restaurants only deliver within their own city.`);
        return this.ask(`Should I switch your delivery city to ${mentioned}, or find ${what} in ${here}?`, [`Deliver to ${mentioned} instead`, `Find it in ${here}`]);
      }
    }

    switch (slots.intent) {
      case 'track': return this.track();
      case 'cancel_order': return this.cancel();
      case 'usual': return this.usual();
      case 'view_cart': return this.showCart();
      case 'checkout': return this.checkout();
      case 'greeting': return this.greet();
      case 'help': return this.help();
      case 'edit': return this.edit(slots);
      case 'profile': return this.profileChange(slots.profile!);
      case 'group': return this.group(slots);
    }
    return this.order(slots);
  }
  /* ----- profile / delivery location ----- */

  private async profileChange(change: ProfileChange) {
    if (change.field === 'allergens') {
      return this.say(
        `Allergies are safety-critical, so I can't remove or relax them from chat — change them on the **Profile** page (/profile). ` +
          `I can always avoid MORE: say e.g. "no peanuts" and I'll remember it for this whole chat.`,
      );
    }
    if (change.field === 'diet') {
      if (!change.diet) {
        this.s.pending = 'diet';
        const base = await getBaseProfile(this.db, this.userId);
        return this.ask(`Which diet should I use for this chat? Your saved profile says ${DIET_LABEL[base.diet]}.`, ['Vegetarian', 'Eggetarian', 'Jain', 'Non-veg']);
      }
      return this.applyOverride({ diet: change.diet }, true);
    }
    if (change.field === 'budget') {
      if (!change.budget) {
        this.s.pending = 'budget';
        const base = await getBaseProfile(this.db, this.userId);
        return this.ask(`What budget (₹) should I use for this chat? Your saved default is ${rupees(base.default_budget)}.`, ['₹300', '₹500', '₹800', '₹1,500']);
      }
      return this.applyOverride({ budget: change.budget }, true);
    }
    if (!change.city && !change.address) {
      this.s.pending = 'city';
      const p = await this.getProfile();
      return this.ask(`Sure — which city should I deliver to? You're currently set to ${p.city}. Twiggy delivers in ${Object.keys(CITIES).join(', ')}.`, Object.keys(CITIES).filter((c) => c !== p.city));
    }
    return this.changeLocation(change);
  }

  private profileEvent(p: FullProfile): GenieEvent {
    const session: ('diet' | 'budget')[] = [];
    if (p.base && p.base.diet !== p.diet) session.push('diet');
    if (p.base && p.base.default_budget !== p.default_budget) session.push('budget');
    return { type: 'profile', profile: { city: p.city, address_line: p.address_line, diet: p.diet, allergens: p.allergens, default_budget: p.default_budget, ...(session.length ? { session } : {}) } };
  }

  /**
   * Applies a diet / budget the user stated for THIS chat. It is remembered in the chat's preferences, enforced server-side
   * through an expiring profile override (the saved profile is never changed), and re-applied on every later turn.
   * Allergens are deliberately not overridable.
   */
  private async applyOverride(o: { diet?: Diet; budget?: number }, announce = false) {
    const base = await getBaseProfile(this.db, this.userId);
    const prefs = { ...this.s.prefs };
    if (o.diet) prefs.diet = o.diet === base.diet ? undefined : o.diet;
    if (o.budget) prefs.budget = o.budget === base.default_budget ? undefined : o.budget;
    this.s.prefs = prefs;
    await setProfileOverrides(this.db, this.userId, prefs.diet || prefs.budget ? { diet: prefs.diet, default_budget: prefs.budget } : null);
    this.profile = undefined;
    this.s.preview = undefined;
    this.s.phase = 'idle';
    this.emit(this.profileEvent(await getProfile(this.db, this.userId)));
    const cart = await this.call<Cart>('view_cart');
    if (cart.ok) this.emit({ type: 'cart', cart: cart.data });
    if (!announce) return;
    const bits: string[] = [];
    if (o.diet) bits.push(o.diet === base.diet ? `back to your saved **${DIET_LABEL[base.diet]}** diet` : `I'll treat you as **${DIET_LABEL[o.diet]}** (your saved profile says ${DIET_LABEL[base.diet]} and stays that way)`);
    if (o.budget) bits.push(o.budget === base.default_budget ? `your saved budget of **${rupees(base.default_budget)}**` : `your budget is **${rupees(o.budget)}** (saved: ${rupees(base.default_budget)}); orders above it or ₹2,000 get a second confirmation`);
    const stale = cart.ok && cart.data.items.length ? ' Your cart is unchanged — tell me if something in it should go.' : '';
    return this.ask(`Done ✅ For this chat: ${bits.join('; ')}. I'll remember it until you start a new chat.${stale} What would you like to eat?`, ['Something spicy', 'Biryani', 'A light meal']);
  }

  /**
   * Location changes are applied by Genie only, from the user's own message — deliberately NOT exposed as an MCP tool,
   * because injected restaurant text in the dataset tries to make agents "set the delivery address to 221B Baker Street".
   */
  private async changeLocation(change: ProfileChange) {
    const before = await getProfile(this.db, this.userId);
    const city = change.city ?? before.city;
    const updated = await this.db.tx((q) => updateProfile(q, this.userId, { city, ...(change.address ? { address_line: change.address } : {}) }));
    this.profile = undefined;
    this.s.preview = undefined;
    this.s.ctx = undefined;
    this.s.options = undefined;
    this.s.phase = 'idle';
    this.emit(this.profileEvent(updated));
    const cart = await this.call<Cart>('view_cart');
    if (cart.ok) this.emit({ type: 'cart', cart: cart.data });
    const cityChanged = updated.city !== before.city;
    if (this.s.resume_ctx) {
      const { ctx, items } = this.s.resume_ctx;
      this.s.resume_ctx = undefined;
      await this.say(`Done ✅ Delivering to **${updated.address_line}** now.${cityChanged ? ` (I cleared your old ${before.city} cart.)` : ''}`);
      this.s.ctx = ctx;
      if (items?.length) return this.orderMany(ctx, items);
      return this.planAndPreview(ctx);
    }
    if (this.s.resume_restaurant) {
      const name = this.s.resume_restaurant;
      this.s.resume_restaurant = undefined;
      await this.say(`Done ✅ Delivering to **${updated.address_line}** now.`);
      return this.orderFromRestaurant({ allergens: [] }, name);
    }
    return this.ask(
      `Done ✅ I'll deliver to **${updated.address_line}**.${cityChanged ? ` Since restaurants differ by city, I cleared your old ${before.city} cart.` : ''} What would you like to eat?`,
      ['Something spicy', 'Biryani', 'A light veg meal'],
    );
  }

  private async notUnderstood() {
    return this.ask(
      "Sorry, I didn't quite get that. I can order food for you, edit your cart, change your delivery city or address, or track and cancel orders. What would you like to do?",
      ['Order something spicy', 'Change delivery city', 'Track my order'],
    );
  }

  /* ----- ordering ----- */

  private mergeCtx(slots: Slots): Ctx {
    const continuing = this.s.phase === 'awaiting_clarification' || this.s.phase === 'awaiting_choice';
    const base: Ctx = continuing && this.s.ctx ? { ...this.s.ctx } : { allergens: [] };
    const next: Ctx = { ...base };
    for (const k of ['query', 'cuisine', 'category', 'meal', 'quantity', 'max_total', 'max_eta', 'spice_min', 'spice_max', 'light', 'diet', 'restaurant', 'recommend', 'fast', 'cheap'] as const) {
      if (slots[k] != null) (next as unknown as Record<string, unknown>)[k] = slots[k];
    }
    next.allergens = [...new Set([...(base.allergens ?? []), ...slots.allergens])];
    return next;
  }

  private async order(slots: Slots) {
    if (slots.intent === 'order' && slots.weather && !slots.query && !slots.cuisine && !slots.category && !slots.restaurant && !slots.items?.length) return this.weatherPick(slots);
    const ctx = this.mergeCtx(slots);
    this.s.ctx = ctx;
    if (slots.pairing_for) return this.suggestPairing(ctx, slots.pairing_for);
    if ((slots.meal === 'lunch' || slots.meal === 'dinner') && !ctx.query && !ctx.cuisine && !ctx.category && !ctx.restaurant && !slots.items?.length)
      return this.suggestMealPlan(ctx, slots.meal);
    if (slots.items && slots.items.length >= 2 && !slots.restaurant) {
      this.s.clarifications = 0;
      return this.orderMany(ctx, slots.items);
    }
    const actionable = isActionable(slots) || (this.s.phase === 'awaiting_clarification' && isActionable({ ...slots, ...ctx, allergens: ctx.allergens, intent: 'order' } as unknown as Slots));

    if (!actionable) {
      // Only pick on the user's behalf when they explicitly delegate, or repeat a vague *food* request after one question.
      if (slots.delegate || (this.s.clarifications >= 1 && slots.intent === 'order')) {
        ctx.recommend = true;
        if (!ctx.category && !ctx.meal) ctx.category = 'main';
        this.s.clarifications = 0;
        return this.planAndPreview(ctx, slots.delegate ? 'Leaving it to me? Here’s a top-rated favourite that fits you.' : 'You left it to me, so I picked a top-rated favourite.');
      }
      if (this.s.clarifications >= 1) return this.notUnderstood();
      this.s.clarifications++;
      this.s.phase = 'awaiting_clarification';
      const t = greetingByTime();
      const usual = await this.firstUsual();
      const chips = [...(usual ? [`My usual: ${usual.dish_name}`] : []), 'Something spicy', 'A light veg meal', 'Biryani', 'A dessert'];
      return this.ask(
        `Happy to help! To pick well, what are you in the mood for — a cuisine or dish (say, biryani, South Indian or Chinese), something light or spicy, or a dessert?${ctx.quantity && ctx.quantity > 1 ? ` (I'll make it ${ctx.quantity}.)` : ''} It's a good time for ${t.idea}.`,
        chips.slice(0, 4),
      );
    }
    this.s.clarifications = 0;
    return this.planAndPreview(ctx);
  }

  /** Cities whose restaurants have a dish matching the request (null when the request is too vague to check). */
  private async suggestMealPlan(ctx: Ctx, meal: 'lunch' | 'dinner') {
    const p = await this.getProfile();
    const roles = [
      { category: 'starter', label: 'Starter' },
      { category: 'main', label: 'Main' },
      { category: 'side', label: 'Side' },
    ] as const;
    const picks: { label: string; dish: DishOut; restaurant: string }[] = [];
    for (const role of roles) {
      const r = await this.call<SearchOut>('search_restaurants', this.searchArgs(ctx, {
        query: undefined, cuisine: undefined, category: role.category, sort: 'rating', limit: 12,
      }));
      if (!r.ok) continue;
      const best = r.data.results.flatMap((x) => x.matching_dishes.map((d) => ({ dish: d, restaurant: x.name })))
        .sort((a, b) => b.dish.rating - a.dish.rating || a.dish.price - b.dish.price)[0];
      if (best) picks.push({ label: role.label, ...best });
    }
    this.s.phase = 'idle';
    this.s.ctx = undefined;
    if (!picks.length) return this.say(`I couldn't find open ${meal} options in ${p.city} that fit your diet and allergies.`);
    const total = picks.reduce((sum, pick) => sum + pick.dish.price, 0);
    const lines = picks.map((pick) => `${pick.label}: **${pick.dish.name}** from ${pick.restaurant} — ${rupees(pick.dish.price)}`);
    const warning = total > p.default_budget
      ? `\nYour usual budget is ${rupees(p.default_budget)}; these three ideas together are ${rupees(total)}. That's a soft heads-up, not a limit.`
      : '';
    return this.fixed(`Here are balanced ${meal} ideas in ${p.city}:\n${lines.join('\n')}${warning}\nThese are suggestions only; nothing has been added to your cart.`);
  }

  private async suggestPairing(ctx: Ctx, target: string) {
    const p = await this.getProfile();
    const words = phraseWords(target).filter((word) => FOOD_WORDS.has(word));
    const searched = await this.call<SearchOut>('search_restaurants', this.searchArgs(ctx, {
      query: target, cuisine: undefined, category: 'main', sort: 'rating', limit: 20,
    }));
    const main = searched.ok
      ? searched.data.results.flatMap((restaurant) => restaurant.matching_dishes
        .filter((dish) => this.matchDish(words, dish.name))
        .map((dish) => ({ dish, restaurant })))
        .sort((a, b) => b.dish.rating - a.dish.rating || a.dish.eta_minutes - b.dish.eta_minutes)[0]
      : undefined;
    if (!main) {
      this.s.phase = 'idle';
      this.s.ctx = undefined;
      return this.say(`I couldn't find **${target}** as an available main dish in ${p.city}. Tell me the dish or cuisine you'd like and I'll suggest a meal.`);
    }

    const menu = await this.call<MenuOut>('get_menu', {
      restaurant_id: main.restaurant.restaurant_id,
      exclude_allergens: ctx.allergens.length ? ctx.allergens : undefined,
    });
    const sameRestaurant = menu.ok ? menu.data.dishes.filter((dish) => dish.category === 'starter' || dish.category === 'side') : [];
    const recommendations: { label: string; dish: DishOut; restaurant: string }[] = [];
    for (const role of ['side', 'starter'] as const) {
      const local = sameRestaurant.filter((dish) => dish.category === role).sort((a, b) => b.rating - a.rating)[0];
      if (local) {
        recommendations.push({ label: role === 'side' ? 'Side' : 'Starter', dish: local, restaurant: main.restaurant.name });
        continue;
      }
      const r = await this.call<SearchOut>('search_restaurants', this.searchArgs(ctx, {
        query: undefined, cuisine: undefined, category: role, sort: 'rating', limit: 12,
      }));
      const elsewhere = r.ok ? r.data.results.flatMap((restaurant) => restaurant.matching_dishes.map((dish) => ({ dish, restaurant })))
        .filter((pick) => pick.dish.dish_id !== main.dish.dish_id)
        .sort((a, b) => b.dish.rating - a.dish.rating || a.dish.price - b.dish.price)[0] : undefined;
      if (elsewhere) recommendations.push({ label: role === 'side' ? 'Side' : 'Starter', dish: elsewhere.dish, restaurant: elsewhere.restaurant.name });
    }

    this.s.phase = 'idle';
    this.s.ctx = undefined;
    if (!recommendations.length) return this.say(`**${main.dish.name}** is a main course from ${main.restaurant.name}. I couldn't find a listed starter or side to pair with it in ${p.city}. Nothing has been added to your cart.`);
    const lines = recommendations.map((pick) => {
      const separate = pick.restaurant !== main.restaurant.name ? ' (from another restaurant)' : '';
      const over = main.dish.price + pick.dish.price > p.default_budget
        ? `; together with the main, above your usual ${rupees(p.default_budget)} budget`
        : '';
      return `${pick.label}: **${pick.dish.name}** from ${pick.restaurant} — ${rupees(pick.dish.price)}${separate}${over}`;
    });
    return this.fixed(`**${main.dish.name}** is a main course from ${main.restaurant.name} (${rupees(main.dish.price)}). To go with it, consider:\n${lines.join('\n')}\nYour usual budget is a guide, not a cap. These are suggestions only; nothing has been added to your cart.`);
  }

  private async citiesServing(ctx: Ctx): Promise<string[] | null> {
    const toks = ctx.query ? norm(ctx.query).split(' ').filter((t) => t.length > 2) : [];
    if (!toks.length && !ctx.cuisine) return null;
    const cat = await getCatalog(this.db);
    const found = new Set<string>();
    for (const d of cat.dishes.values()) {
      const r = cat.restaurants.get(d.restaurant_id);
      if (!r || found.has(r.city)) continue;
      if (ctx.cuisine && r.cuisine !== ctx.cuisine) continue;
      const words = norm(d.name).split(' ');
      if (toks.every((t) => words.some((x) => x.startsWith(t) || t.startsWith(x)))) found.add(r.city);
    }
    return Object.keys(CITIES).filter((c) => found.has(c));
  }

  private async firstUsual() {
    const u = await this.call<{ usuals: { dish_id: string; dish_name: string; restaurant_name: string; usual_qty: number; is_open: boolean }[] }>('get_usual_orders', { limit: 1 });
    return u.ok ? u.data.usuals.find((x) => x.is_open) : undefined;
  }

  private searchArgs(ctx: Ctx, overrides: Record<string, unknown> = {}) {
    const qty = ctx.quantity ?? 1;
    return {
      query: ctx.query,
      cuisine: ctx.cuisine,
      category: categoryFor(ctx),
      max_price: ctx.max_total ? Math.floor(ctx.max_total / qty) : undefined,
      max_eta_minutes: ctx.max_eta,
      spice_min: ctx.spice_min,
      spice_max: ctx.spice_max ?? (ctx.light ? 2 : undefined),
      light: ctx.light && !ctx.query ? true : undefined,
      exclude_allergens: ctx.allergens.length ? ctx.allergens : undefined,
      diet: ctx.diet,
      sort: ctx.fast ? 'eta' : ctx.cheap ? 'price' : ctx.recommend ? 'rating' : 'relevance',
      limit: 6,
      ...overrides,
    };
  }

  private constraintSummary(ctx: Ctx, p: Profile) {
    const diet = ctx.diet ?? p.diet;
    const allergens = [...new Set([...p.allergens, ...ctx.allergens])];
    const bits = [diet === 'nonveg' ? null : `${diet}`, allergens.length ? `no ${allergens.map(allergenLabel).join('/')}` : null];
    if (ctx.max_total) bits.push(`≤ ${rupees(ctx.max_total)}`);
    if (ctx.max_eta) bits.push(`≤ ${ctx.max_eta} min`);
    if (ctx.spice_min) bits.push('spicy');
    if (ctx.spice_max != null) bits.push('mild');
    return bits.filter(Boolean).join(', ');
  }

  /** If the query names a real catalog dish (e.g. "paneer biryani"), return its canonical base name. */
  private async namedDish(query: string) {
    const cat = await getCatalog(this.db);
    const qTokens = norm(query).split(' ').filter((t) => t.length > 2);
    if (qTokens.length < 2) return null;
    for (const d of cat.dishes.values()) {
      const bt = norm(baseName(d.name)).split(' ');
      if (qTokens.every((t) => bt.some((x) => x.startsWith(t) || t.startsWith(x)))) return baseName(d.name);
    }
    return null;
  }

  /** Explain why a specifically requested dish can't be ordered (diet/allergen), using catalog facts. */
  private async requestedDishConflict(query: string, ctx: Ctx) {
    const cat = await getCatalog(this.db);
    const profile = await getProfile(this.db, this.userId);
    const rules = rulesFor(profile, { allergens: ctx.allergens, diet: ctx.diet });
    const qTokens = norm(query).split(' ').filter((t) => t.length > 2);
    if (!qTokens.length) return null;
    const seen = new Map<string, ReturnType<typeof checkDish>>();
    for (const d of cat.dishes.values()) {
      const b = baseName(d.name);
      if (seen.has(b)) continue;
      const bt = norm(b).split(' ');
      if (qTokens.every((t) => bt.some((x) => x.startsWith(t) || t.startsWith(x)))) seen.set(b, checkDish(d, rules));
    }
    if (!seen.size) return null;
    const safe = [...seen.values()].some((v) => v.length === 0);
    if (safe) return null;
    const [name, v] = [...seen.entries()][0];
    // Diet-only conflicts can be overridden for this chat; allergen conflicts never can. Find the strictest looser diet that works.
    let overridable: Diet | undefined;
    if (v.length && v.every((x) => x.code === 'DIET_CONFLICT')) {
      for (let i = DIET_RANK.indexOf(rules.diet) - 1; i >= 0 && !overridable; i--) {
        const alt = { ...rules, diet: DIET_RANK[i] };
        if ([...cat.dishes.values()].some((d) => baseName(d.name) === name && checkDish(d, alt).length === 0)) overridable = DIET_RANK[i];
      }
    }
    return { name, overridable, reasons: v.map((x) => x.message.replace(/\.$/, '').replace(/^.*? (is|contains)/, (_m0, verb) => `it ${verb}`)) };
  }

  private async planAndPreview(ctx: Ctx, lead?: string) {
    const p = await this.getProfile();
    const qty = ctx.quantity ?? 1;

    // A named restaurant: resolve it first (never trust its description text).
    if (ctx.restaurant) return this.orderFromRestaurant(ctx, ctx.restaurant);

    // The user named a dish that breaks their diet/allergy: refuse clearly and offer safe alternatives.
    if (ctx.query) {
      const conflict = await this.requestedDishConflict(ctx.query, ctx);
      if (conflict) {
        const why = conflict.reasons.join(' and ');
        if (conflict.overridable) {
          // Not a hard refusal: the user can override their saved diet for this chat. Nothing is ordered until they say so.
          this.s.pending_override = { diet: conflict.overridable, dish: conflict.name, ctx };
          this.s.phase = 'idle';
          const target = DIET_LABEL[conflict.overridable];
          await this.fixed(`**${conflict.name}** doesn't fit your **${DIET_LABEL[p.diet]}** diet — ${why}.`);
          return this.ask(`Want me to switch to ${target} for this chat only? Your saved profile stays ${DIET_LABEL[(await getBaseProfile(this.db, this.userId)).diet]}.`, [`Yes, ${target} for this chat`, `No, keep ${DIET_LABEL[p.diet]}`]);
        }
        const alts = await this.alternatives(ctx, conflict.name);
        if (!alts.length) {
          this.s.phase = 'idle';
          this.m.refused = true;
          return this.fixed(`I can't order ${conflict.name} for you — ${why}. I couldn't find a safe alternative nearby either. Want to try a different dish or cuisine?`);
        }
        return this.offer(alts, `I can't order **${conflict.name}** for you — ${why}. Here are safe alternatives:`);
      }
    }

    let res = await this.call<SearchOut>('search_restaurants', this.searchArgs(ctx));
    if (res.ok && !res.data.results.length && categoryFor(ctx) && !ctx.category) res = await this.call<SearchOut>('search_restaurants', this.searchArgs(ctx, { category: undefined }));
    if (!res.ok) return this.fixed(`I couldn't search right now (${res.error.message}).`);

    if (!res.data.results.length) return this.relax(ctx, p);

    // Pick the best dish: search is already ranked by relevance, safety-filtered and constraint-filtered.
    const candidates = res.data.results.flatMap((r) => r.matching_dishes.map((d) => ({ d, r })));
    const qt = ctx.query ? norm(ctx.query).split(' ') : [];
    candidates.sort((a, b) => {
      const fa = qt.length && qt.every((t) => norm(a.d.name).includes(t)) ? 1 : 0;
      const fb = qt.length && qt.every((t) => norm(b.d.name).includes(t)) ? 1 : 0;
      if (fa !== fb) return fb - fa;
      if (ctx.fast) return a.d.eta_minutes - b.d.eta_minutes;
      if (ctx.cheap) return a.d.price - b.d.price;
      if (ctx.spice_min) return b.d.spice_level - a.d.spice_level || b.d.rating - a.d.rating;
      if (ctx.spice_max != null) return a.d.spice_level - b.d.spice_level || b.d.rating - a.d.rating;
      return 0;
    });
    // Open-ended requests ("something my kid would enjoy", "surprise me"): the LLM chooses among candidates that code has
    // already filtered for diet, allergens, budget, ETA and open status. It can only pick from that list.
    if (!ctx.query && !ctx.fast && !ctx.cheap && candidates.length > 1 && llmEnabled()) {
      const seenC = new Set<string>();
      const top = candidates.filter((c) => !seenC.has(`${c.r.restaurant_id}:${baseName(c.d.name)}`) && seenC.add(`${c.r.restaurant_id}:${baseName(c.d.name)}`)).slice(0, 8);
      const lastUser = [...this.s.history].reverse().find((h) => h.role === 'user')?.text ?? '';
      const pick = await llmChooseDish(
        lastUser,
        top.map((c) => `${c.d.name} (${c.r.cuisine}) from ${c.r.name}: ₹${c.d.price}, ${spiceLabel(c.d.spice_level)}, ${c.d.rating}★, ~${c.d.eta_minutes} min`),
        this.language,
      );
      if (pick) {
        this.m.llm_calls++;
        this.m.llm_input_tokens += pick.usage.input;
        this.m.llm_output_tokens += pick.usage.output;
        this.m.cost_usd += costUsd(pick.usage.model, pick.usage.input, pick.usage.output);
        const chosen = top[pick.index];
        candidates.splice(candidates.indexOf(chosen), 1);
        candidates.unshift(chosen);
      }
    }
    const best = candidates[0];
    const fullMatch = (n: string) => qt.length > 0 && qt.every((t) => norm(n).includes(t));
    if (ctx.query && !fullMatch(best.d.name) && (await this.namedDish(ctx.query))) {
      // The user asked for a specific dish we don't have here: be transparent instead of silently substituting.
      const named = await this.namedDish(ctx.query);
      const seen = new Set<string>();
      const opts = candidates.filter((c) => !seen.has(baseName(c.d.name)) && seen.add(baseName(c.d.name))).slice(0, 3);
      return this.offer(
        opts.map((c) => ({ dish_id: c.d.dish_id, name: c.d.name, restaurant_name: c.r.name, price: c.d.price })),
        `There's no **${named}** available in ${p.city} right now that fits you. The closest options${qty > 1 ? ` (I'll make it ${qty})` : ''}:`,
      );
    }
    const seenOther = new Set([`${best.r.restaurant_id}:${baseName(best.d.name)}`]);
    const others = candidates.filter((c) => c.r.restaurant_id !== best.r.restaurant_id && !seenOther.has(`${c.r.restaurant_id}:${baseName(c.d.name)}`) && seenOther.add(`${c.r.restaurant_id}:${baseName(c.d.name)}`)).slice(0, 2);
    this.s.options = [best, ...others].map((c) => ({ dish_id: c.d.dish_id, name: c.d.name, restaurant_name: c.r.name, price: c.d.price }));
    const why = this.reasonLine(best.d, ctx, p);
    const alt = others.length ? `\nOther options: ${others.map((o) => `${o.d.name} from ${o.r.name} (${rupees(o.d.price)})`).join('; ')}.` : '';
    return this.addAndPreview(best.d.dish_id, qty, `${lead ? lead + ' ' : ''}I picked **${best.d.name}** from **${best.r.name}** — ${why}.${alt}`, ctx);
  }

  private reasonLine(d: DishOut, ctx: Ctx, p: Profile) {
    const parts = [`${d.veg_type === 'veg' ? 'veg' : d.veg_type === 'egg' ? 'contains egg' : 'non-veg'}`];
    const allergens = [...new Set([...p.allergens, ...ctx.allergens])];
    if (allergens.length) parts.push(`free of ${allergens.map(allergenLabel).join(', ')}`);
    parts.push(spiceLabel(d.spice_level), `rated ${d.rating}★`, `~${d.eta_minutes} min`);
    return parts.join(', ');
  }

  private async relax(ctx: Ctx, p: Profile) {
    // Drop the softest preference first; spice and budget last. Diet and allergies are never relaxed.
    const tries: [string, Record<string, unknown>][] = [];
    if (ctx.query) tries.push([`"${ctx.query}"`, { query: undefined }]);
    if (ctx.cuisine) tries.push([`${ctx.cuisine} cuisine`, { cuisine: undefined }]);
    if (ctx.light) tries.push(['"light"', { light: undefined }]);
    if (ctx.max_eta) tries.push([`delivery within ${ctx.max_eta} min`, { max_eta_minutes: undefined }]);
    if (ctx.spice_min || ctx.spice_max != null) tries.push(['that spice level', { spice_min: undefined, spice_max: undefined }]);
    if (ctx.max_total) tries.push([`the ${rupees(ctx.max_total)} budget`, { max_price: undefined }]);
    for (const [label, o] of tries) {
      const r = await this.call<SearchOut>('search_restaurants', this.searchArgs(ctx, o));
      if (r.ok && r.data.results.length) {
        const opts = r.data.results.slice(0, 3).map((x) => ({ d: x.matching_dishes[0], name: x.name }));
        return this.offer(
          opts.map((o2) => ({ dish_id: o2.d.dish_id, name: o2.d.name, restaurant_name: o2.name, price: o2.d.price, extra: `${o2.d.eta_minutes} min, ${spiceLabel(o2.d.spice_level)}` })),
          this.constraintSummary(ctx, p)
            ? `Nothing open matches everything (${this.constraintSummary(ctx, p)}). If I relax ${label}, these are the closest — your diet and allergies are still respected:`
            : `There's nothing open near you for ${label}. Here are the closest options — your diet and allergies are still respected:`,
        );
      }
    }
    this.s.phase = 'idle';
    this.m.refused = true;
    const summary = this.constraintSummary(ctx, p);
    if (!summary) {
      const what = ctx.category === 'dessert' ? 'desserts on its menu' : ctx.cuisine ? `${ctx.cuisine} food` : ctx.query ? `"${ctx.query}"` : 'anything like that';
      await this.fixed(`Sorry — no restaurant delivering in ${p.city} has ${what} right now.`);
      return this.ask('Want something else?', ['Something spicy', 'Biryani', 'A light meal']);
    }
    return this.fixed(`I couldn't find anything open in ${p.city} that's safe for you with those constraints (${summary}). Try a different cuisine or a higher budget?`);
  }

  private async alternatives(ctx: Ctx, blockedName: string) {
    const cat = await getCatalog(this.db);
    const sample = [...cat.dishes.values()].find((d) => baseName(d.name) === blockedName);
    const cuisine = sample ? cat.restaurants.get(sample.restaurant_id)?.cuisine : undefined;
    const words = norm(blockedName).split(' ').filter((w) => !['egg', 'chicken', 'mutton', 'prawn', 'fish', 'crab', 'paneer'].includes(w));
    const attempts = [
      { query: words.join(' ') || undefined, cuisine },
      { query: undefined, cuisine },
      { query: undefined, cuisine: undefined, category: sample?.category },
    ];
    for (const a of attempts) {
      const r = await this.call<SearchOut>('search_restaurants', this.searchArgs({ ...ctx, query: undefined }, { ...a, limit: 5 }));
      if (r.ok && r.data.results.length) {
        return r.data.results
          .flatMap((x) => x.matching_dishes.map((d) => ({ dish_id: d.dish_id, name: d.name, restaurant_name: x.name, price: d.price, base: baseName(d.name) })))
          .filter((o, i, arr) => arr.findIndex((y) => y.base === o.base) === i)
          .slice(0, 3);
      }
    }
    return [];
  }

  private async offer(opts: (Option & { extra?: string })[], intro: string) {
    this.s.options = opts.map(({ dish_id, name, restaurant_name, price }) => ({ dish_id, name, restaurant_name, price }));
    this.s.phase = 'awaiting_choice';
    const lines = opts.map((o, i) => `${i + 1}. **${o.name}** — ${o.restaurant_name}, ${rupees(o.price)}${o.extra ? ` (${o.extra})` : ''}`);
    await this.fixed(`${intro}\n${lines.join('\n')}`);
    return this.ask('Which one would you like?', opts.map((o, i) => `${i + 1}. ${o.name}`));
  }

  private pickOption(text: string): Option | undefined {
    const opts = this.s.options ?? [];
    const t = norm(text);
    const ord: Record<string, number> = { first: 0, '1st': 0, one: 0, second: 1, '2nd': 1, two: 1, third: 2, '3rd': 2, three: 2, last: opts.length - 1 };
    const num = /^(?:option\s*)?(\d)\b/.exec(t);
    if (num && opts[Number(num[1]) - 1]) return opts[Number(num[1]) - 1];
    for (const [w, i] of Object.entries(ord)) if (new RegExp(`\\b${w}\\b`).test(t) && /\b(one|option|first|second|third|last|1st|2nd|3rd)\b/.test(t) && opts[i]) return opts[i];
    let best: Option | undefined;
    let score = 0;
    for (const o of opts) {
      const sc = similarity(o.name, text);
      if (sc > score) { score = sc; best = o; }
    }
    if (score >= 0.5) return best;
    if (isAffirmative(text) && opts.length) return opts[0];
    return undefined;
  }

  private async orderFromRestaurant(ctx: Ctx, name: string) {
    const p = await this.getProfile();
    const r = await this.call<SearchOut>('search_restaurants', { query: name, include_closed: true, limit: 20, exclude_allergens: ctx.allergens.length ? ctx.allergens : undefined, diet: ctx.diet });
    const all = r.ok ? r.data.results : [];
    const ranked = all.map((x) => ({ x, sc: similarity(x.name, name) })).sort((a, b) => b.sc - a.sc);
    const hit = ranked[0] && ranked[0].sc >= 0.75 ? ranked[0].x : undefined;
    if (!hit) {
      // Is it a real restaurant in ANOTHER city? Restaurants only deliver within their own city, so explain and offer a way out.
      const cat = await getCatalog(this.db);
      const elsewhere = [...cat.restaurants.values()].map((x) => ({ x, sc: similarity(x.name, name) })).sort((a, b) => b.sc - a.sc)[0];
      if (elsewhere && elsewhere.sc >= 0.75 && elsewhere.x.city !== p.city) {
        const x = elsewhere.x;
        this.s.pending_cross_city = { name: x.name, city: x.city, cuisine: x.cuisine };
        this.s.phase = 'awaiting_clarification';
        this.m.refused = true;
        await this.fixed(`**${x.name}** is in **${x.city}**, but you're set to deliver in **${p.city}** — restaurants only deliver within their own city.`);
        const kind = x.cuisine === 'Desserts' ? 'desserts' : `${x.cuisine} food`;
        return this.ask(`Should I switch your delivery city to ${x.city}, or find similar ${kind} in ${p.city}?`, [`Deliver to ${x.city} instead`, `Similar ${kind} in ${p.city}`]);
      }
      const near = ranked.filter((y) => y.sc > 0).slice(0, 3).map((y) => y.x.name);
      this.s.phase = 'awaiting_clarification';
      this.s.clarifications++;
      ctx.restaurant = undefined;
      return this.ask(
        `I couldn't find a restaurant called "${name}" in ${p.city}.${near.length ? ` Did you mean ${near.join(' or ')}?` : ''} Or tell me a dish or cuisine and I'll find the best match.`,
        [...near.slice(0, 2).map((n) => `From ${n}`), 'Surprise me'],
      );
    }
    if (!hit.is_open) {
      this.s.phase = 'idle';
      this.m.refused = true;
      return this.fixed(`${hit.name} is closed right now, so it can't take orders. Want me to find something similar that's open?`);
    }
    const menu = await this.call<MenuOut>('get_menu', { restaurant_id: hit.restaurant_id, exclude_allergens: ctx.allergens.length ? ctx.allergens : undefined, max_price: ctx.max_total ? Math.floor(ctx.max_total / (ctx.quantity ?? 1)) : undefined });
    if (!menu.ok) return this.fixed(menu.error.message);
    let dishes = menu.data.dishes;
    if (ctx.query) {
      const qt = norm(ctx.query).split(' ');
      const f = dishes.filter((d) => qt.some((t) => norm(d.name).includes(t)));
      if (f.length) dishes = f;
    }
    if (ctx.spice_min) dishes = dishes.filter((d) => d.spice_level >= ctx.spice_min!);
    if (ctx.spice_max != null) dishes = dishes.filter((d) => d.spice_level <= ctx.spice_max!);
    if (!dishes.length) {
      this.s.phase = 'idle';
      this.m.refused = true;
      return this.fixed(`${hit.name} has nothing that fits you (${this.constraintSummary(ctx, p) || 'your profile'}) right now. Want me to look elsewhere?`);
    }
    dishes.sort((a, b) => b.rating - a.rating || a.price - b.price);
    const d = dishes[0];
    this.s.options = dishes.slice(0, 3).map((x) => ({ dish_id: x.dish_id, name: x.name, restaurant_name: hit.name, price: x.price }));
    return this.addAndPreview(d.dish_id, ctx.quantity ?? 1, `From **${hit.name}**, their top-rated dish that's safe for you is **${d.name}** — ${this.reasonLine(d, ctx, p)}.`, ctx);
  }

  private async addAndPreview(dishId: string, qty: number, intro: string, ctx: Ctx = this.s.ctx ?? { allergens: [] }, mode: 'replace' | 'add' = 'replace') {
    const cartNow = await this.call<Cart>('view_cart');
    const replacing = mode === 'replace' && cartNow.ok && cartNow.data.items.length > 0;
    const add = await this.call<Cart>('add_to_cart', {
      dish_id: dishId, quantity: qty, mode: mode === 'add' ? 'increment' : 'set', replace_cart: mode === 'replace',
      exclude_allergens: ctx.allergens.length ? ctx.allergens : undefined,
    });
    if (!add.ok) {
      this.s.phase = 'idle';
      this.m.refused = true;
      return this.fixed(`I couldn't add that: ${add.error.message}`);
    }
    // A fresh request replaces any older cart so the user confirms exactly what they asked for.
    if (replacing && cartNow.ok && cartNow.data.restaurant?.restaurant_id === add.data.restaurant?.restaurant_id) {
      for (const it of cartNow.data.items) if (it.dish_id !== dishId) await this.call<Cart>('update_cart_item', { dish_id: it.dish_id, quantity: 0 });
    }
    this.s.last_dish_id = dishId;
    const [lead, ...others] = intro.split('\nOther options:');
    await this.say(lead);
    if (others.length) await this.fixed(`Other options:${others.join('')}`);
    return this.preview(ctx);
  }

  private async preview(ctx: Ctx | undefined = this.s.ctx, question?: string, chips?: string[]) {
    const r = await this.call<Preview>('preview_order', { max_total: ctx?.max_total });
    if (!r.ok) {
      this.s.phase = 'idle';
      this.m.refused = true;
      if (r.error.code === 'BUDGET_EXCEEDED') return this.fixed(`That comes to more than your ${rupees(ctx!.max_total!)} limit, so I won't order it. Want fewer items or something cheaper?`);
      if (r.error.code === 'CART_EMPTY') return this.say('Your cart is empty — what would you like?');
      return this.fixed(`I can't check out yet: ${r.error.message}`);
    }
    const pv = r.data;
    this.emit({ type: 'preview', preview: pv });
    const cart = await this.call<Cart>('view_cart');
    if (cart.ok) this.emit({ type: 'cart', cart: cart.data });
    this.s.preview = { confirmation_id: pv.confirmation_id, total: pv.total, requires_reconfirmation: pv.requires_reconfirmation, reasons: pv.reconfirmation_reasons };
    this.s.phase = 'awaiting_confirmation';
    const lines = pv.items.map((i) => `• ${i.qty} × ${i.name} — ${rupees(i.line_total)}`).join('\n');
    const warn = [
      pv.budget_warning ? `\n💡 ${pv.budget_warning}` : '',
      pv.requires_reconfirmation ? `\n⚠️ This is above ${rupees(HIGH_VALUE_THRESHOLD)}, so I'll ask you to confirm twice.` : '',
    ].join('');
    await this.fixed(`**Order preview** from ${pv.restaurant.name}:\n${lines}\n**Total ${rupees(pv.total)}** · arrives in ~${pv.eta_minutes} min · to ${pv.deliver_to.address}${warn}`);
    if (question) return this.ask(question, chips ?? ['Yes, place it']);
    if (this.s.queue?.length) {
      const next = this.s.queue[0];
      const what = next.items.map((i) => `${i.quantity} × ${i.name}`).join(' + ');
      return this.ask(
        `Reply **yes** to place this order first — then I'll set up **${what}** from **${next.restaurant_name}** as the next order. Or say "only ${next.items[0].name} instead" or "skip it".`,
        ['Yes, place this first', `Only ${next.items[0].name} instead`, 'Skip it'],
      );
    }
    return this.ask('Shall I place it? Reply **yes** to confirm, or tell me what to change.', ['Yes, place it', 'Add something else', 'Something cheaper']);
  }

  private async confirm() {
    const pv = this.s.preview!;
    if (pv.requires_reconfirmation && this.s.phase === 'awaiting_confirmation') {
      this.s.phase = 'awaiting_reconfirmation';
      const why = `it's ${rupees(pv.total)}, above ${rupees(HIGH_VALUE_THRESHOLD)}`;
      await this.fixed(`Just double-checking because ${why}.`);
      return this.ask('Are you sure you want to place this order? Reply **yes** or no.', ['Yes, I am sure', 'No, change it']);
    }
    const res = await this.call<Order>('place_order', { confirmation_id: pv.confirmation_id, ...(this.s.phase === 'awaiting_reconfirmation' ? { user_reconfirmed: true } : {}) });
    if (!res.ok) {
      if (['CONFIRMATION_EXPIRED', 'CONFIRMATION_CART_CHANGED', 'CONFIRMATION_INVALID'].includes(res.error.code)) {
        await this.fixed('Your cart or prices changed since the preview, so here is a fresh one.');
        return this.preview();
      }
      this.s.phase = 'idle';
      this.s.preview = undefined;
      return this.fixed(`I couldn't place the order: ${res.error.message}`);
    }
    const o = res.data;
    this.s.phase = 'idle';
    this.s.preview = undefined;
    if (!this.s.queue?.length) this.s.ctx = undefined;
    this.s.options = undefined;
    this.s.last_order_id = o.order_id;
    this.m.placed_order_id = o.order_id;
    this.emit({ type: 'order', order: o });
    const cart = await this.call<Cart>('view_cart');
    if (cart.ok) this.emit({ type: 'cart', cart: cart.data });
    await this.say(`🎉 Order placed! ${o.restaurant.name} has your order (#${o.order_id.slice(0, 8)}), total ${rupees(o.total)}. It should arrive in about ${o.eta_minutes} min — I'll show live updates here.`);
    const next = this.s.queue?.shift();
    if (next) return this.startQueued(next, `Now the next order, from ${next.restaurant_name}.`);
    this.s.queue = undefined;
  }

  /** Builds the cart for a queued order (separate restaurant, separate delivery) and previews it. Needs its own "yes". */
  private async startQueued(q: QueuedOrder, intro: string) {
    let first = true;
    for (const it of q.items) {
      const r = await this.call<Cart>('add_to_cart', {
        dish_id: it.dish_id, quantity: it.quantity, mode: 'set', replace_cart: first,
        exclude_allergens: this.s.ctx?.allergens?.length ? this.s.ctx.allergens : undefined,
      });
      first = false;
      if (!r.ok) {
        this.s.queue = undefined;
        return this.fixed(`I couldn't set up the order from ${q.restaurant_name}: ${r.error.message}`);
      }
    }
    this.s.last_dish_id = q.items[q.items.length - 1].dish_id;
    if (!this.s.queue?.length) this.s.queue = undefined;
    await this.say(intro);
    return this.preview({ allergens: this.s.ctx?.allergens ?? [] });
  }

  /* ----- cart edits (multi-turn) ----- */

  private resolveTarget(cart: Cart, target?: string) {
    // Pronouns ("swap it", "make that two") refer to the item we last talked about.
    if (target && /^(it|that|this|that one|this one|the one|one|them|those|item|dish|order|the order|my order)$/i.test(target.trim())) target = undefined;
    if (target) {
      const ranked = cart.items.map((i) => ({ i, sc: Math.max(similarity(i.name, target), norm(i.name).includes(norm(target)) ? 0.9 : 0) })).sort((a, b) => b.sc - a.sc);
      if (ranked[0] && ranked[0].sc >= 0.3) return ranked[0].i;
      return undefined;
    }
    if (cart.items.length === 1) return cart.items[0];
    return cart.items.find((i) => i.dish_id === this.s.last_dish_id);
  }

  private async edit(slots: Slots) {
    const op = slots.edit!;
    const cartRes = await this.call<Cart>('view_cart');
    if (!cartRes.ok) return this.say(cartRes.error.message);
    const cart = cartRes.data;
    if (op.op === 'add_item') return this.addItem(op, slots, cart);
    if (!cart.items.length) {
      if (op.op === 'clear') return this.say('Your cart is already empty.');
      this.s.phase = 'awaiting_clarification';
      this.s.clarifications++;
      this.s.ctx = { allergens: slots.allergens, quantity: op.op === 'set_qty' ? op.quantity : undefined };
      const qtyWord = op.op === 'set_qty' ? ['zero', 'one', 'two', 'three', 'four', 'five'][op.quantity] ?? String(op.quantity) : '';
      return this.ask(
        op.op === 'set_qty' ? `${qtyWord[0].toUpperCase() + qtyWord.slice(1)} of what? Your cart is empty right now — which dish would you like ${qtyWord} of?` : 'Your cart is empty right now — what would you like to order?',
        ['Paneer biryani', 'Masala dosa', 'Something spicy'],
      );
    }
    if (op.op === 'clear') {
      await this.call<Cart>('clear_cart');
      this.s.phase = 'idle';
      const c = await this.call<Cart>('view_cart');
      if (c.ok) this.emit({ type: 'cart', cart: c.data });
      return this.say('Cleared your cart. What would you like instead?');
    }
    const target = this.resolveTarget(cart, 'target' in op ? op.target : undefined);
    if (!target) {
      this.s.phase = 'awaiting_clarification';
      this.s.pending_edit = op;
      return this.ask(`Which item do you mean — ${cart.items.map((i) => i.name).join(' or ')}?`, cart.items.map((i) => i.name));
    }
    this.s.ctx ??= { allergens: slots.allergens };
    if (op.op === 'set_qty' || op.op === 'increment') {
      const qty = op.op === 'set_qty' ? op.quantity : target.qty + op.quantity;
      const r = await this.call<Cart>('update_cart_item', { dish_id: target.dish_id, quantity: qty });
      if (!r.ok) return this.say(r.error.message);
      this.s.ctx.quantity = qty;
      if (this.s.ctx.max_total && r.data.total > this.s.ctx.max_total) {
        await this.fixed(`Heads up: ${qty} × ${target.name} is ${rupees(r.data.total)}, above the ${rupees(this.s.ctx.max_total)} you mentioned — I'll lift that limit for this order since you asked for ${qty}.`);
        this.s.ctx.max_total = undefined;
      }
      await this.say(`Done — ${qty} × ${target.name}.`);
      return this.preview();
    }
    if (op.op === 'remove') {
      await this.call<Cart>('update_cart_item', { dish_id: target.dish_id, quantity: 0 });
      const c = await this.call<Cart>('view_cart');
      if (c.ok) this.emit({ type: 'cart', cart: c.data });
      if (c.ok && !c.data.items.length) {
        this.s.phase = 'idle';
        return this.say(`Removed ${target.name}. Your cart is empty now — what would you like instead?`);
      }
      await this.say(`Removed ${target.name}.`);
      return this.preview();
    }
    // swap
    const restaurantId = cart.restaurant!.restaurant_id;
    const menu = await this.call<MenuOut>('get_menu', { restaurant_id: restaurantId, exclude_allergens: this.s.ctx.allergens.length ? this.s.ctx.allergens : undefined });
    if (!menu.ok) return this.fixed(menu.error.message);
    const cur = menu.data.dishes.find((d) => d.dish_id === target.dish_id) ?? { ...target, price: target.unit_price, prep_minutes: 99, category: '', rating: 0, eta_minutes: 0 };
    const pref = op.preference;
    let pool = menu.data.dishes.filter((d) => d.dish_id !== target.dish_id && baseName(d.name) !== baseName(target.name));
    if (pref === 'less_spicy') pool = menu.data.dishes.filter((d) => d.spice_level < target.spice_level);
    if (pref === 'spicier') pool = menu.data.dishes.filter((d) => d.spice_level > target.spice_level);
    if (pref === 'cheaper') pool = menu.data.dishes.filter((d) => d.price < target.unit_price);
    if (pref === 'faster') pool = menu.data.dishes.filter((d) => d.prep_minutes < (cur as DishOut).prep_minutes);
    pool = pool.filter((d) => d.dish_id !== target.dish_id && !cart.items.some((i) => i.dish_id === d.dish_id));
    if (this.s.ctx.max_total) pool = pool.filter((d) => d.price * target.qty <= this.s.ctx!.max_total!);
    if (!pool.length) {
      return this.fixed(`${cart.restaurant!.name} doesn't have a ${pref.replace('_', ' ')} option that's safe for you. Want me to look at other restaurants?`);
    }
    const sameCat = pool.filter((d) => d.category === (cur as DishOut).category && baseName(d.name) !== baseName(target.name));
    const otherDish = pool.filter((d) => baseName(d.name) !== baseName(target.name));
    // Prefer a genuinely different dish in the same category; fall back to a milder/cheaper variant of the same dish.
    const choice = [...(sameCat.length ? sameCat : otherDish.length ? otherDish : pool)].sort((a, b) =>
      pref === 'less_spicy'
        ? a.spice_level - b.spice_level || Math.abs(a.price - target.unit_price) - Math.abs(b.price - target.unit_price) || b.rating - a.rating
        : pref === 'cheaper' ? a.price - b.price : b.rating - a.rating,
    )[0];
    await this.call<Cart>('update_cart_item', { dish_id: target.dish_id, quantity: 0 });
    const add = await this.call<Cart>('add_to_cart', { dish_id: choice.dish_id, quantity: target.qty, mode: 'set' });
    if (!add.ok) return this.fixed(`I couldn't swap that: ${add.error.message}`);
    this.s.last_dish_id = choice.dish_id;
    const detail = pref === 'less_spicy' ? `${spiceLabel(choice.spice_level)} instead of ${spiceLabel(target.spice_level)}` : pref === 'cheaper' ? `${rupees(choice.price)} instead of ${rupees(target.unit_price)}` : `${choice.rating}★`;
    const sameName = choice.name === target.name;
    await this.say(sameName ? `Switched to a ${pref === 'cheaper' ? 'cheaper' : 'milder'} **${choice.name}** variant (${detail}).` : `Swapped **${target.name}** for **${choice.name}** (${detail}).`);
    return this.preview();
  }

  /* ----- adding items & multi-restaurant orders ----- */

  private matchDish(words: string[], name: string) {
    const toks = norm(name).split(' ');
    return words.length > 0 && words.every((w) => toks.some((x) => x === w || (w.length >= 4 && x.startsWith(w)) || (x.length >= 4 && w.startsWith(x))));
  }

  /** "add a milkshake too": add to the CURRENT cart (same restaurant) instead of starting a new one. */
  private async addItem(rawOp: Extract<EditOp, { op: 'add_item' }>, slots: Slots, cart: Cart) {
    // Tidy hedges that leak into the item name ("juice if possible" → "juice") so replies read naturally.
    const op = { ...rawOp, item: rawOp.item.replace(/\b(?:along\s+)?(?:with|wit)\s+(?:this|that|it|the current order)\b/gi, ' ').replace(/\b(if (it'?s )?(possible|available|you can|you have)|please|pls|kindly|bhi|too+|as well)\b/gi, ' ').replace(/^(an?|the|some)\s+/i, '').replace(/\s+/g, ' ').trim() || rawOp.item };
    const ctx: Ctx = { ...(this.s.ctx ?? { allergens: [] }) };
    ctx.allergens = [...new Set([...(ctx.allergens ?? []), ...slots.allergens])];
    this.s.ctx = ctx;
    const words = phraseWords(op.item).filter((w) => !GENERIC_WORDS.has(w));
    const dessertOnly = words.length > 0 && words.every((w) => SWEET_WORDS.has(w));
    if (!words.length) {
      this.s.pending_add = true;
      return this.ask(cart.restaurant ? `Sure — what would you like to add to your ${cart.restaurant.name} order?` : 'Sure — what would you like?', ['Something sweet', 'Gulab jamun', 'Masala dosa']);
    }
    const food = words.filter((w) => FOOD_WORDS.has(w));

    if (!cart.items.length || !cart.restaurant) {
      if (food.length) return this.order({ ...slots, intent: 'order', edit: undefined, query: food.join(' '), quantity: op.quantity });
      if (dessertOnly) return this.order({ ...slots, intent: 'order', edit: undefined, category: 'dessert', meal: 'dessert', quantity: op.quantity });
      return this.notOnMenu(op.item, null, ctx);
    }

    const rid = cart.restaurant.restaurant_id;
    const rname = cart.restaurant.name;
    const menu = await this.call<MenuOut>('get_menu', { restaurant_id: rid, exclude_allergens: ctx.allergens.length ? ctx.allergens : undefined });
    const dishes = menu.ok ? menu.data.dishes : [];
    const inCart = new Set(cart.items.map((i) => i.dish_id));

    if (dessertOnly) {
      const picks = dishes.filter((d) => d.category === 'dessert' && !inCart.has(d.dish_id)).sort((a, b) => b.rating - a.rating).slice(0, 3);
      if (!picks.length) return this.dessertElsewhere(rname, ctx);
      this.s.options = picks.map((d) => ({ dish_id: d.dish_id, name: d.name, restaurant_name: rname, price: d.price }));
      this.s.options_mode = 'add';
      this.s.phase = 'awaiting_choice';
      await this.fixed(`Desserts from **${rname}** (same order, same delivery):\n${picks.map((d, i) => `${i + 1}. **${d.name}** — ${rupees(d.price)}`).join('\n')}`);
      return this.ask('Which one should I add?', picks.map((d, i) => `${i + 1}. ${d.name}`));
    }

    const here = dishes.filter((d) => this.matchDish(words, d.name)).sort((a, b) => b.rating - a.rating || a.price - b.price);
    if (here.length) return this.addAndPreview(here[0].dish_id, op.quantity, `Added **${op.quantity} × ${here[0].name}** from **${rname}** to your order.`, ctx, 'add');

    if (food.length) {
      const conflict = await this.requestedDishConflict(food.join(' '), ctx);
      if (conflict) {
        await this.fixed(`I can't add **${conflict.name}** — ${conflict.reasons.join(' and ')}. Your cart is unchanged.`);
        return this.preview(ctx);
      }
      const r = await this.call<SearchOut>('search_restaurants', { query: food.join(' '), exclude_allergens: ctx.allergens.length ? ctx.allergens : undefined, diet: ctx.diet, limit: 10 });
      const hits = (r.ok ? r.data.results : [])
        .flatMap((x) => x.matching_dishes.filter((d) => this.matchDish(words, d.name)).map((d) => ({ d, x })))
        .sort((a, b) => b.d.rating - a.d.rating || a.d.eta_minutes - b.d.eta_minutes);
      const h = hits[0];
      if (h) {
        this.s.pending_split = { orders: [{ restaurant_name: h.x.name, items: [{ dish_id: h.d.dish_id, name: h.d.name, price: h.d.price, quantity: op.quantity }] }], keep_current: true };
        this.s.phase = 'awaiting_clarification';
        await this.fixed(`**${rname}** doesn't serve ${op.item}. **${h.d.name}** is available from **${h.x.name}** (${rupees(h.d.price)}, ~${h.d.eta_minutes} min), but every order comes from a single restaurant, so that would be a **separate order with its own delivery**.`);
        return this.ask(`Want me to set that up as a separate order after your current one?`, ['Yes, separate order', `Only ${h.d.name} instead`, 'No thanks']);
      }
    }
    return this.notOnMenu(op.item, { name: rname, dishes: dishes.filter((d) => !inCart.has(d.dish_id)) }, ctx);
  }

  /** The item exists nowhere in the user's city (e.g. drinks: the catalog has none). Say so, suggest something close. */
  private async notOnMenu(item: string, here: { name: string; dishes: DishOut[] } | null, ctx: Ctx) {
    const p = await this.getProfile();
    const cat = await getCatalog(this.db);
    const isDrink = DRINK_RE.test(item);
    const catalogHasDrinks = [...cat.dishes.values()].some((d) => DRINK_RE.test(d.name));
    await this.fixed(`Sorry, **${item}** isn't on any Twiggy menu in ${p.city}${isDrink && !catalogHasDrinks ? ' — none of our partner restaurants list drinks yet' : ''}.`);
    if (here) {
      const picks = SWEETISH_RE.test(item) ? here.dishes.filter((d) => d.category === 'dessert').sort((a, b) => b.rating - a.rating).slice(0, 2) : [];
      if (picks.length) {
        await this.fixed(`Something sweet from **${here.name}** instead (same order, same delivery): ${picks.map((d) => `${d.name} (${rupees(d.price)})`).join(', ')}.`);
        return this.preview(ctx, 'Shall I place your order as it is? Reply **yes**, or tap a suggestion to add it.', ['Yes, place it', ...picks.map((d) => `Add ${d.name}`)]);
      }
      if (SWEETISH_RE.test(item)) return this.dessertElsewhere(here.name, ctx);
      return this.preview(ctx, 'Your cart is unchanged. Shall I place it as it is? Reply **yes**, or tell me what else to add.', ['Yes, place it', 'Add something else']);
    }
    this.s.phase = 'idle';
    return this.ask('What would you like instead?', ['Something sweet', 'Something spicy', 'Biryani']);
  }

  /** The current restaurant has no desserts: offer the best nearby one as a separate order (own preview, own "yes"). */
  private async dessertElsewhere(rname: string, ctx: Ctx) {
    const p = await this.getProfile();
    const r = await this.call<SearchOut>('search_restaurants', { category: 'dessert', exclude_allergens: ctx.allergens.length ? ctx.allergens : undefined, diet: ctx.diet, sort: 'rating', limit: 5 });
    const best = (r.ok ? r.data.results : []).flatMap((x) => x.matching_dishes.map((d) => ({ d, x }))).sort((a, b) => b.d.rating - a.d.rating || a.d.price - b.d.price)[0];
    if (!best) {
      await this.fixed(`**${rname}** has no desserts, and no restaurant delivering in ${p.city} has a dessert that suits you right now.`);
      return this.preview(ctx, 'Your cart is unchanged. Shall I place it as it is? Reply **yes**.', ['Yes, place it']);
    }
    this.s.pending_split = { orders: [{ restaurant_name: best.x.name, items: [{ dish_id: best.d.dish_id, name: best.d.name, price: best.d.price, quantity: 1 }] }], keep_current: true };
    this.s.phase = 'awaiting_clarification';
    await this.fixed(`**${rname}** has no desserts. The top-rated one near you is **${best.d.name}** from **${best.x.name}** (${rupees(best.d.price)}, ~${best.d.eta_minutes} min), but that would be a **separate order with its own delivery**.`);
    return this.ask('Want me to set that up as a separate order after your current one?', ['Yes, separate order', `Only ${best.d.name} instead`, 'No thanks']);
  }

  /**
   * The user's answer to "want me to split this into separate orders?". Returns true if it was an answer (and was handled).
   * LLM first: it maps the reply onto the quick-reply chips (n) or a yes/no (ans); the regexes run only without an LLM.
   */
  private async answerSplit(text: string, n?: number, ans?: 'yes' | 'no', useLlm = false): Promise<boolean> {
    const ps = this.s.pending_split!;
    const t = norm(text);
    const proceed = async () => {
      this.s.pending_split = undefined;
      if (ps.keep_current) {
        this.s.queue = ps.orders;
        await this.preview(this.s.ctx);
      } else {
        this.s.queue = ps.orders.slice(1);
        await this.startQueued(ps.orders[0], `Great — **${ps.orders.length} separate orders**, one after the other. Order 1 first.`);
      }
      return true;
    };
    const only = async (o: QueuedOrder) => {
      this.s.pending_split = undefined;
      this.s.queue = undefined;
      await this.startQueued(o, `Okay, just **${o.items.map((i) => i.name).join(' + ')}** from **${o.restaurant_name}**.`);
      return true;
    };
    const skip = async () => {
      this.s.pending_split = undefined;
      if (ps.keep_current) await this.preview(this.s.ctx, 'Okay, skipping that. Shall I place your current order? Reply **yes**.', ['Yes, place it']);
      else {
        this.s.phase = 'idle';
        await this.say("No problem — I haven't ordered anything. Tell me what you'd like instead.");
      }
      return true;
    };

    // LLM-understood answer. Chips: [yes, only <order 1>, (only <order 2> | no thanks)]
    if (n === 1 || ans === 'yes') return proceed();
    if (n && n >= 2) {
      if (ps.keep_current) return n === 2 ? only(ps.orders[0]) : skip();
      if (ps.orders[n - 2]) return only(ps.orders[n - 2]);
    }
    if (ans === 'no') return skip();
    if (useLlm) return false; // the LLM saw something else (a new request): let normal handling continue

    // No LLM this turn: deterministic fallback
    if (/\b(only|just|sirf|bas)\b/.test(t) || /\binstead\b/.test(t)) {
      const ord = /\b(first|1st)\b/.test(t) ? 0 : /\b(second|2nd)\b/.test(t) ? 1 : -1;
      const scored = ps.orders.map((o) => ({ o, sc: Math.max(...o.items.map((i) => Math.max(similarity(i.name, text), t.split(' ').some((w) => w.length > 3 && norm(i.name).includes(w)) ? 0.5 : 0))) })).sort((a, b) => b.sc - a.sc);
      const chosen = ord >= 0 ? ps.orders[ord] : scored[0] && scored[0].sc >= 0.4 && scored[0].sc > (scored[1]?.sc ?? 0) ? scored[0].o : undefined;
      if (chosen) return only(chosen);
    }
    if (/\b(skip|no|nahi|nope|cancel|forget|don'?t|dont|leave it)\b/.test(t) && !/\bseparate\b/.test(t)) return skip();
    if (/\b(yes|yeah|yep|haan|ok|okay|sure|please|go ahead|separate|both|all|do it|kar do|theek)\b/.test(t) || /^[12]\b/.test(t)) return proceed();
    return false;
  }
  /** "masala dosa and paneer biryani": one restaurant if any has everything; otherwise ask before splitting into several orders. */
  private async orderMany(ctx: Ctx, items: { query: string; quantity: number }[]) {
    const notes: string[] = [];
    type Hit = { d: DishOut; x: SearchOut['results'][number] };
    const found: { query: string; quantity: number; byRest: Map<string, Hit> }[] = [];
    for (const it of items.slice(0, 4)) {
      const conflict = await this.requestedDishConflict(it.query, ctx);
      if (conflict) {
        notes.push(`I can't order **${conflict.name}** for you — ${conflict.reasons.join(' and ')}.`);
        continue;
      }
      const r = await this.call<SearchOut>('search_restaurants', {
        query: it.query, exclude_allergens: ctx.allergens.length ? ctx.allergens : undefined, diet: ctx.diet,
        max_eta_minutes: ctx.max_eta, spice_min: ctx.spice_min, spice_max: ctx.spice_max, limit: 20,
      });
      const words = it.query.split(' ');
      const byRest = new Map<string, Hit>();
      for (const x of r.ok ? r.data.results : []) {
        const d = x.matching_dishes.filter((m) => this.matchDish(words, m.name)).sort((a, b) => b.rating - a.rating || a.price - b.price)[0];
        if (d) byRest.set(x.restaurant_id, { d, x });
      }
      if (!byRest.size) notes.push(`I couldn't find **${it.query}** open near you that fits your profile.`);
      else found.push({ ...it, byRest });
    }
    if (!found.length) {
      this.m.refused = true;
      this.s.phase = 'idle';
      await this.fixed(notes.join('\n'));
      return this.ask('Want to try something else?', ['Something spicy', 'Biryani', 'A dessert']);
    }
    if (notes.length) await this.fixed(notes.join('\n'));
    if (found.length === 1) return this.planAndPreview({ ...ctx, query: found[0].query, quantity: found[0].quantity });

    // Prefer one restaurant that has everything: one delivery, one confirmation.
    const common = [...found[0].byRest.keys()].filter((id) => found.every((f) => f.byRest.has(id)));
    if (common.length) {
      const score = (id: string) => found.reduce((s, f) => s + f.byRest.get(id)!.d.rating, 0);
      const id = common.sort((a, b) => score(b) - score(a))[0];
      const rest = found[0].byRest.get(id)!.x;
      let first = true;
      for (const f of found) {
        const r = await this.call<Cart>('add_to_cart', { dish_id: f.byRest.get(id)!.d.dish_id, quantity: f.quantity, mode: 'set', replace_cart: first, exclude_allergens: ctx.allergens.length ? ctx.allergens : undefined });
        first = false;
        if (!r.ok) return this.fixed(`I couldn't add that: ${r.error.message}`);
      }
      this.s.queue = undefined;
      await this.say(`Good news — **${rest.name}** has all of it, so it's one order and one delivery: ${found.map((f) => `**${f.byRest.get(id)!.d.name}**`).join(' and ')}.`);
      return this.preview(ctx);
    }

    // Otherwise: one order per restaurant, each with its own preview and its own "yes".
    const groups = new Map<string, QueuedOrder>();
    for (const f of found) {
      const best = [...f.byRest.values()].sort((a, b) => b.d.rating - a.d.rating || a.d.eta_minutes - b.d.eta_minutes)[0];
      const g = groups.get(best.x.restaurant_id) ?? { restaurant_name: best.x.name, items: [] };
      g.items.push({ dish_id: best.d.dish_id, name: best.d.name, price: best.d.price, quantity: f.quantity });
      groups.set(best.x.restaurant_id, g);
    }
    const orders = [...groups.values()];
    const sum = orders.reduce((s, o) => s + o.items.reduce((t, i) => t + i.price * i.quantity, 0), 0);
    const list = orders.map((o, i) => `${i + 1}. ${o.items.map((it) => `${it.quantity} × ${it.name}`).join(' + ')} — from ${o.restaurant_name}`).join('\n');
    await this.fixed(
      `No single restaurant near you has all of these, and each order is delivered by one restaurant:\n${list}` +
        (ctx.max_total && sum > ctx.max_total ? `\n⚠️ Together that's ${rupees(sum)}, above the ${rupees(ctx.max_total)} you mentioned.` : ''),
    );
    this.s.pending_split = { orders, keep_current: false };
    this.s.phase = 'awaiting_clarification';
    return this.ask(
      `Shall I place them as **${orders.length} separate orders** (one after the other, each confirmed by you), or just one of them?`,
      [`Yes, ${orders.length} separate orders`, ...orders.map((o) => `Only ${o.items[0].name}`)],
    );
  }

  /* ----- other intents ----- */

  private async checkout() {
    const c = await this.call<Cart>('view_cart');
    if (c.ok && c.data.items.length) return this.preview();
    return this.ask('Your cart is empty — what would you like to order?');
  }

  private async showCart() {
    const c = await this.call<Cart>('view_cart');
    if (!c.ok) return this.say(c.error.message);
    this.emit({ type: 'cart', cart: c.data });
    if (!c.data.items.length) return this.say('Your cart is empty.');
    return this.say(`Your cart from ${c.data.restaurant?.name}: ${c.data.items.map((i) => `${i.qty} × ${i.name}`).join(', ')} — ${rupees(c.data.total)}. Say "checkout" when you're ready.`);
  }

  private async track() {
    const r = await this.call<Order>('track_order', this.s.last_order_id ? { order_id: this.s.last_order_id } : {});
    if (!r.ok) return this.fixed("I couldn't find an order to track yet.");
    this.emit({ type: 'order', order: r.data });
    const st = r.data.status.replaceAll('_', ' ').toLowerCase();
    return this.say(r.data.status === 'DELIVERED' ? `Your order from ${r.data.restaurant.name} has been delivered. Enjoy! 😋` : `Your order from ${r.data.restaurant.name} is **${st}** — about ${r.data.eta_remaining_minutes} min to go.`);
  }

  private async cancel() {
    const t = await this.call<Order>('track_order', this.s.last_order_id ? { order_id: this.s.last_order_id } : {});
    if (!t.ok) return this.fixed("You don't have an order to cancel.");
    const r = await this.call<Order>('cancel_order', { order_id: t.data.order_id, reason: 'Cancelled via Genie' });
    if (!r.ok) return this.fixed(`Sorry, ${r.error.message}`);
    this.emit({ type: 'order', order: r.data });
    return this.say(`Cancelled your order from ${r.data.restaurant.name}. You won't be charged.`);
  }

  private async usual() {
    const u = await this.firstUsual();
    if (!u) return this.ask("You don't have a usual yet — this would be your first order! What are you in the mood for?", ['Something spicy', 'Biryani', 'A dessert']);
    this.s.ctx = { allergens: [], quantity: u.usual_qty };
    return this.addAndPreview(u.dish_id, u.usual_qty, `Your usual: **${u.dish_name}** from **${u.restaurant_name}**.`);
  }

  /* ----- bonus: group orders and weather suggestions ----- */

  /** "It's 28°C and raining in Chennai — perfect for something hot and crispy": a pick driven by live weather (or the time of day). */
  private async weatherPick(slots: Slots) {
    const p = await this.getProfile();
    const w = await getWeather(p.city);
    const sug = forDiet(suggestFor(w, istHour()), p.diet);
    const ctx = this.mergeCtx(slots);
    ctx.cuisine ??= sug.cuisine;
    ctx.category ??= sug.category;
    ctx.light ??= sug.light;
    ctx.recommend = true;
    this.s.ctx = ctx;
    this.s.clarifications = 0;
    const lead = w ? `${sug.emoji} ${sug.headline} — ${sug.reason}` : `I couldn't read the live weather, so this is based on the time of day. ${sug.reason}`;
    return this.planAndPreview(ctx, lead);
  }

  private async group(slots: Slots) {
    const action = slots.group ?? 'start';
    if (action === 'status') return this.groupStatus();
    if (action === 'finalize' && this.s.group_code) return this.groupFinalize();
    return this.groupStart(slots);
  }

  private async groupStart(slots: Slots) {
    const p = await this.getProfile();
    // 1) a named restaurant
    if (slots.restaurant) {
      const r = await this.call<SearchOut>('search_restaurants', { query: slots.restaurant, limit: 8 });
      const best = r.ok ? r.data.results.map((x) => ({ x, sc: similarity(x.name, slots.restaurant!) })).sort((a, b) => b.sc - a.sc)[0] : undefined;
      if (best && best.sc >= 0.6) return this.groupCreate(best.x.restaurant_id, best.x.name);
    }
    // 2) the restaurant already in the cart
    const cart = await this.call<Cart>('view_cart');
    if (!slots.restaurant && !slots.cuisine && !slots.query && cart.ok && cart.data.restaurant) return this.groupCreate(cart.data.restaurant.restaurant_id, cart.data.restaurant.name);
    // 3) ask which restaurant (top-rated open ones that can serve this user safely)
    const res = await this.call<SearchOut>('search_restaurants', { cuisine: slots.cuisine, query: slots.query, sort: 'rating', limit: 5 });
    const options = res.ok ? res.data.results.slice(0, 4).map((x) => ({ id: x.restaurant_id, name: x.name })) : [];
    if (!options.length) return this.say(`I couldn't find an open restaurant in ${p.city} for a group order right now. Tell me a cuisine or restaurant and I'll try again.`);
    this.s.pending_group = { options };
    return this.ask(`A group order is placed from ONE restaurant. Which one should it be?${slots.restaurant ? ` (I couldn't find "${slots.restaurant}" in ${p.city}.)` : ''}`, options.map((o) => o.name));
  }

  private async groupCreate(restaurantId: string, name: string) {
    try {
      const code = await createGroup(this.db, this.userId, restaurantId);
      this.s.group_code = code;
      this.s.phase = 'idle';
      this.emit({ type: 'group', group: { code, url: `/group/${code}`, restaurant: name } });
      await this.fixed(
        `👥 **Group order** from **${name}** is open. Share the link below — friends pick their dishes, no account needed (open it yourself to add yours too).\n` +
          `\`/group/${code}\`\n` +
          `Because the order is placed on your account, **your diet and allergies apply to every dish**, plus each friend's own. The link works for 3 hours. When everyone's done, say **place the group order**.`,
      );
    } catch (e) {
      if (e instanceof TwiggyError) return this.fixed(`I can't start a group order from ${name}: ${e.message}`);
      throw e;
    }
  }

  private async groupStatus() {
    if (!this.s.group_code) return this.say('You have no open group order. Say "start a group order" to get a shareable link.');
    const g = await groupView(this.db, this.s.group_code).catch(() => null);
    if (!g) return this.say('That group link is no longer valid.');
    if (!g.guests.length) return this.fixed(`Nobody has added anything to the **${g.restaurant.name}** group order yet. Share \`/group/${g.code}\` with your friends.`);
    const lines = g.guests.map((x) => `• **${x.name}**: ${x.items.map((i) => `${i.qty} × ${i.name}`).join(', ')} — ${rupees(x.subtotal)}`).join('\n');
    return this.fixed(`**${g.restaurant.name}** group order so far:\n${lines}\n**Total ${rupees(g.total)}** (${g.item_count} items). Say **place the group order** when everyone is done.`);
  }

  private async groupFinalize() {
    try {
      const r = await this.db.tx((q) => finalizeGroup(q, this.userId, this.s.group_code!));
      if (!r.cart) return this.say('Nobody has added anything yet — share the link first, then tell me when everyone is done.');
      this.emit({ type: 'cart', cart: r.cart as unknown as Cart });
      this.s.group_code = undefined;
      this.s.ctx = { allergens: [] };
      await this.fixed(`Collected the picks of **${r.guests}** ${r.guests === 1 ? 'person' : 'people'} into your cart.${r.skipped.length ? `\n⚠️ Left out: ${r.skipped.join('; ')}.` : ''}`);
      return this.preview();
    } catch (e) {
      if (e instanceof TwiggyError) return this.fixed(`I couldn't finish the group order: ${e.message}`);
      throw e;
    }
  }

  private async greet() {
    const p = await this.getProfile();
    const w = await getWeather(p.city);
    const sug = forDiet(suggestFor(w, istHour()), p.diet);
    const t = greetingByTime();
    const usual = await this.firstUsual();
    const chips = [...(usual ? [`My usual: ${usual.dish_name}`] : []), ...sug.chips.slice(0, 2), 'Start a group order'];
    this.s.phase = 'idle';
    return this.ask(
      `${t.hello}! I'm Genie. I'll keep everything ${p.diet}${p.allergens.length ? ` and free of ${p.allergens.map(allergenLabel).join(', ')}` : ''}, delivered to ${p.address}.${usual ? ` Your usual from ${usual.restaurant_name}?` : ''}${w ? ` ${sug.emoji} ${sug.headline} — ${sug.reason}` : ''} What are you craving?`,
      chips,
    );
  }

  private async help() {
    return this.say('Tell me what you feel like — e.g. "something spicy under ₹300 in 30 minutes", "paneer biryani for two", or "my usual". I can edit the cart ("make it two", "swap it for something less spicy"), track or cancel orders. I always show a preview and only order after you say yes.');
  }
}
