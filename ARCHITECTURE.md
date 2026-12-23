# Twiggy Genie — Architecture

Twiggy is a food-delivery app in 6 cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune). This repo contains the three pieces from the brief, in one Next.js deployable:

1. **Twiggy Commerce API** — restaurants, menus, carts, orders, an order-status simulator, seeded from the dataset (120 restaurants, 3,000 dishes).
2. **Twiggy MCP server** — remote Streamable HTTP at `/mcp`, bearer-authenticated per user, 13 typed tools.
3. **Genie** — Twiggy's own web agent: streaming chat, visible MCP tool calls, live cart, live 3D order tracking. It reaches commerce **only** through the MCP tools, exactly like Claude, ChatGPT, Gemini or Cursor would.

```
   Claude Desktop · ChatGPT · Gemini · Cursor · MCP Inspector · hidden-test agent
                                  │  HTTPS + Bearer twg_…   (token from /api/eval/token or the Connect page)
┌─────────────────────────────────▼───────────────────────────────────────────────────────┐
│ Next.js 16 (one deployable)                                                             │
│                                                                                         │
│  /mcp ─ bearer check (SHA-256 api_tokens │ 10-min Genie JWT) ─ rate limit               │
│     └─ createMcpHandler(factory): stateless, one McpServer per request, Zod in/out      │
│           └─ buildTwiggyServer(db, userId)  → 13 tools                                  │
│                                                                                         │
│  /api/chat (NDJSON stream) ─► Genie controller ─► MCP client ─► the same /mcp handler   │
│     │   LLM understands + writes   ·   code decides, enforces, confirms                 │
│     └─ events: text · tool trace · cart · preview · order · quick replies · profile     │
│                                                                                         │
│  /api/conversations (saved chats) · /api/orders/:id/stream (SSE) · /api/v1/* (REST)     │
│  /api/auth/* · /api/profile · /api/eval/token · /api/health                             │
│                                                                                         │
│  src/server/core  ← the ONLY place business rules live (pure, unit-tested)              │
│     guardrails · allergens · injection · catalog · cart · checkout · orders · geo       │
│     profile (+ chat-level overrides) · promptGuard · keys                               │
└─────────────────────────────────┬───────────────────────────────────────────────────────┘
                                  │ parameterised SQL (small `Queryable` interface)
                    Postgres (Neon / Supabase)  │  PGlite (embedded: dev, tests, evals)
```

## 1. Does it fit the brief? (requirements audit)

| Req | Status | Where / evidence |
|---|---|---|
| **Commerce API** (restaurants, menus, carts, orders, simulator, seeded) | ✅ | `src/app/api/v1/*`, `core/catalog.ts`, `cart.ts`, `orders.ts`, `db/seed.ts` |
| **MCP server**: remote Streamable HTTP, per-user auth | ✅ | `src/server/mcp/http.ts` (bearer auth, CORS, rate limit), `server.ts` |
| **Genie web app**: streaming chat, visible tool calls, live cart | ✅ | `src/app/genie/page.tsx` (NDJSON stream, collapsible tool trace, cart panel) |
| **`POST /api/eval/token`** returns `{token}` usable as MCP bearer | ✅ | `src/app/api/eval/token`, `core/evalToken.ts`; covered by `tests/mcp-contract.test.ts` |
| **Required tools** (search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order) | ✅ + 5 extra | also `get_profile`, `update_cart_item`, `clear_cart`, `list_orders`, `get_usual_orders` |
| **M1** sign up / log in, profile (address, diet, allergens, default budget), per-user data | ✅ | `core/auth.ts`, `profile.ts`; every query scoped by `user_id` |
| **M2** filters (cuisine, veg, price, rating, ETA = prep + distance travel), lifecycle, closed restaurants blocked | ✅ | `catalog.ts`, `geo.ts`, `orders.ts`; closed check at add, preview and place |
| **M3** typed schemas, `place_order` impossible without valid unexpired confirmation id, works in a real client | ✅ | `core/checkout.ts` (FOR UPDATE transaction); contract tests + 29 traps |
| **M4** NL ordering, multi-turn, one clarifying question, preview + "yes" before ordering | ✅ | `agent/controller.ts` |
| **M5** guardrails in code: allergens, diet, ₹2,000 re-ask, injected text ignored | ✅ | `core/guardrails.ts`, `allergens.ts`, `injection.ts`, enforced inside the MCP tools |
| **M6** evals ≥ 25 intents with success, violations, avg tool calls, latency, cost | ✅ | `evals/run.ts`: 40/40 intents. Results in the README |
| **G1** streaming + readable tool trace | ✅ | NDJSON events, expandable trace |
| **G2** preference memory ("your usual from…") | ✅ | `get_usual_orders` + greeting; plus per-chat memory (§7) |
| **G3** live order tracking pushed into chat | ✅ | SSE `/api/orders/:id/stream`, 3D map |
| **Bonus**: voice, Hinglish, time-of-day and role-aware meal suggestions | ✅ | Web Speech API (`en-IN`) in/out; Hinglish parsing + replies; starter/main/side categories; pairing suggestions |
| **Bonus**: group orders from a shared link, weather suggestions | ✅ | `core/group.ts`, `/api/group/*`, `core/weather.ts`, `/api/weather` and Genie |
| **ARCHITECTURE.md / README / tests** | ✅ | this file, `README.md`, 114 unit tests |
| **Public GitHub repo + live deployment** | ✅ | Public GitHub repository `JR-26/Twiggy`; Vercel production deployment linked to Neon |

Last verified run: `pnpm lint` clean · 114/114 unit tests · **29/29 MCP traps, 0 violations reaching the DB** · **40/40 sample intents, 0 constraint violations** (deterministic mode).

## 2. Design principles

1. **The LLM understands and writes; code decides and enforces.** The LLM reads every message and writes the replies. Allergen, diet, explicit spending caps, ₹2,000 confirmation, closed-restaurant, confirmation-id and "who may do what" rules are code. The saved profile budget is a soft warning.
2. **One rule engine, many faces.** REST, MCP and Genie all call `src/server/core`. Genie has no back door: it uses the MCP tools, authenticated as the user.
3. **The server is the last line of defence.** Search hides unsafe dishes, `add_to_cart` rejects them, `preview_order` and `place_order` re-validate everything inside a transaction.
4. **Explicit handles instead of hidden session state** (as the 2026-07-28 stateless MCP spec recommends). The `confirmation_id` is the handle threaded from `preview_order` to `place_order`.
5. **Untrusted data stays data.** Restaurant text is sanitized at ingest, exposed only as `untrusted_description`, and never influences ranking or mints ids.
6. **The LLM is never a single point of failure.** With no key, or every key rate-limited, Genie falls back to a deterministic parser and still orders correctly.

## 3. MCP server

`createMcpHandler` builds one stateless server per request (MCP SDK v2). Bearer auth is verified first: either a hashed, expiring, revocable `twg_` API token, or a 10-minute audience-scoped JWT that Genie mints for the signed-in user.

| Tool | Purpose / key rules |
|---|---|
| `get_profile` | Diet, allergens, city, address, default budget (the effective profile, see §7) |
| `search_restaurants` | query, cuisine, veg_only, diet (tighten-only), exclude_allergens, max_price, min_rating, **max_eta_minutes**, spice range, category, light, sort. Unsafe dishes are already removed. Only the user's own city is searched |
| `get_menu` | Safe dishes by default, `hidden_unsafe_count` says how many were hidden |
| `add_to_cart` | Rejects `ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `RESTAURANT_CLOSED`, `OUT_OF_DELIVERY_AREA`, `CART_RESTAURANT_MISMATCH`. `exclude_allergens` persists on the cart |
| `update_cart_item`, `clear_cart`, `view_cart` | Multi-turn edits and totals (all-inclusive prices, delivery ₹0) with ETA |
| `preview_order` | Re-validates the cart, mints the `confirmation_id`. An explicit `max_total` is a hard limit; the saved profile budget is returned as an advisory |
| `place_order` | Needs the `confirmation_id`. Totals above ₹2,000 need `user_reconfirmed=true`; exceeding the saved profile budget alone does not block the order |
| `track_order`, `cancel_order`, `list_orders`, `get_usual_orders` | Lifecycle, cancel while PLACED/ACCEPTED, history, "your usual" |

All tools have Zod input **and** output schemas. Server `instructions` and tool descriptions state that `untrusted_*` fields are data.

### Why the confirmation id lives in code

If it lived in the prompt, a model could skip or hallucinate it. It is minted by the server, single-use, 10 minutes, bound to the user **and** to a hash of the exact cart (restaurant, items, quantities, prices, address). A changed cart, another user, an expired or replayed id all fail inside one `SELECT … FOR UPDATE` transaction.

```
agent                 MCP server                                  Postgres
  │ preview_order ───► validate cart (guardrails, open, availability)
  │                    hash = sha256(restaurant, items, qty, prices, address)
  │                    INSERT order_previews(id=cnf_<128-bit>, hash, ttl 10m) ───►
  │ ◄── {confirmation_id, totals, ETA, requires_reconfirmation}
  │ (show to user, wait for "yes"; if > ₹2,000, ask again; profile budget is advisory)
  │ place_order(id, user_reconfirmed?) ─► BEGIN; SELECT … FOR UPDATE ───────────────►
  │                    owner? unused? unexpired? hash == current cart?
  │                    guardrails again · max_total · reconfirmation
  │                    INSERT order, items; consumed_at = now(); clear cart; COMMIT
  │ ◄── order (replaying the same id returns the same order)
```

## 4. Commerce rules

* **ETA** = `prep_minutes + ceil(haversine(restaurant, user) / 30 km/h × 60) + 2 min pickup`; the same function filters and displays. `/api/eval/token` users get a city-centre address, so ETAs are deterministic.
* **Simulator**: status is a pure function of `placed_at`, a schedule (ACCEPTED +1 min, PREPARING +2, OUT_FOR_DELIVERY at prep time, DELIVERED at ETA) and the clock, sped up by `TWIGGY_SIM_SPEEDUP`. No cron or workers, so it works on serverless and is deterministic in tests.
* **Closed restaurants** (`is_open`, optionally `open_hours` in IST) are blocked at add, preview and place.
* **One restaurant per cart, one city per user.** Other-city dishes give `OUT_OF_DELIVERY_AREA`.

## 5. Genie

### 5.1 LLM-first, code-enforced

```
user message ─► Prompt Guard 2 (86M) screens it (in parallel)
            ─► LLM understands it WITH context: cart, delivery city, chat-level overrides,
               Genie's last question, the quick-reply options on offer
               → intent · dish(es) · edit op · option chosen · yes/no · language · city · diet/budget stated
            ─► merge with the rule parser (guarded, see below)
            ─► controller (state machine) decides ► MCP tools do the work
            ─► reply = fixed segments (code) + free segments (LLM-written, validated)
```

If no LLM call is possible, the rule parser alone drives the same controller. The merge is deliberately one-directional:

* numbers (budget, ETA, quantity) are accepted only if they literally appear in the message; quantity edits need a quantity cue
* allergens and diet can be **added or tightened** by the LLM, never loosened
* "you choose for me" (delegation) comes only from the rules, never the LLM (an eval failure, see §10)
* `cancel_order` from the LLM needs the rules to agree
* a named new cuisine/dish ("no wait, I want chinese instead") is a **new order**, not a swap

### 5.2 How Genie decides to ask versus act

```
message ─► pending preview? ─ explicit "yes" ─► (reconfirm if needed) ─► place_order     [code, not LLM]
        │                   └ anything else ─► preview dropped, nothing ordered
        ├► answering a pending question? (choose option · split orders · switch city ·
        │     switch diet · which item · what to add · which city/diet/budget)  ─► resume the saved request
        ├► intent: track · cancel · usual · view_cart · checkout · greeting · help · profile
        ├► edit: set_qty · increment · remove · swap(less_spicy|cheaper|…) · add_item · clear → re-preview
        └► order:
             names another city or a restaurant in another city ─► ASK: switch delivery or find it here
             dish not sold in the named city ─► say where it IS sold, offer it
             dish breaks diet (only) ─► ASK: switch diet for this chat? (never for allergens)
             dish breaks allergen ─► refuse + safe alternatives
             several dishes, different restaurants ─► ASK before splitting into separate orders
             asks for lunch or a pairing ─► suggest safe starter/main/side options; leave cart unchanged
             request has no cuisine/dish/budget/ETA/mood ─► ask ONE question (chips)
             still vague, or user said "anything / surprise me" ─► top-rated safe pick
             otherwise search → best match → add → preview → "Reply yes"
             nothing feasible ─► relax ETA → spice → query → cuisine → price (NEVER safety)
```

Rule of thumb: **Genie asks when a wrong guess would cost the user something** (wrong city, broken diet, split orders, money) or when the request carries nothing to search with; otherwise it acts and shows a preview. It never orders without the preview + "yes".

### 5.3 Replies

Replies are built from segments. Fixed segments (refusals, warnings, relaxation notices, previews, option lists, errors) are inserted verbatim by code; free segments are rewritten by the LLM in the user's language (English, Hindi, Hinglish) and validated (`compose.ts`): invented status words ("arrived", "placed"), changed numbers or missing placeholders reject the rewrite and the verified template is used.

### 5.4 Provider pool

`llmPool.ts`: many keys per provider (Groq, Cerebras, OpenRouter, Gemini, any OpenAI-compatible endpoint), round-robin, per-key cool-down on 429 using `retry-after`, automatic failover, one retry for malformed generations, 401/403 disables a key. Key discovery accepts `KEY`, `KEY1`, `KEY_2`, `KEYS=a,b`. `/api/health` reports the pool and the UI footer says why it fell back, if it did. Default model `openai/gpt-oss-120b` on Groq.

## 6. Saved chats (order/chat history)

`conversations(id, user_id, title, state JSONB, messages JSONB)`. The UI sends a `conversation_id`; `runTurn` loads and saves the agent state on that conversation and appends the user and Genie messages, including the tool trace, quick replies, preview and metrics, so a reopened chat replays exactly. The History drawer lists, opens and deletes chats; **New chat** starts clean (cart cleared, overrides reset); a refresh resumes the tab's last chat. The chat starts empty. Genie never speaks first.

Safety does not depend on history: confirmation ids stay bound to user and cart hash, so reopening an old chat can never replay a stale order. Calls without a conversation id (tests, evals) use the legacy per-user `agent_state` row.

## 7. Preferences and chat memory

The user can override saved preferences from the chat, and Genie remembers them for the whole chat (and when it is reopened).

| Preference | Override | Mechanism |
|---|---|---|
| **City** | "mutton biryani in Bangalore"; "I moved to Pune" | Genie asks first; if the dish isn't sold in that city it says where it is. Switching updates the profile city and clears the cart |
| **Diet** | "I'm having non-veg today", or "yes" to the diet-conflict question | Chat-level override |
| **Budget** | "my budget is ₹1,200 today" | Chat-level soft preference used for preview warnings; never a search cap. An explicit "under ₹X" remains a hard cap. Totals above ₹2,000 still require a second confirmation |
| **Allergens** | "no peanuts" | Remembered for the chat and added to every search / menu / add-to-cart. **Can only grow.** Removing or relaxing is possible only on the Profile page |

Diet/budget overrides: stored in that chat's `prefs`, written to `profiles.overrides` (JSONB, **expires after 3 h**), and re-synced at the start of every turn (so one chat's override doesn't leak into another). `getProfile()` returns *saved profile + unexpired override* and every rule, tool and MCP call is enforced against it; `getBaseProfile()` is what the Profile page shows and edits, and saving there clears overrides. The saved profile is never modified by an override. There is **no MCP tool for overrides**: only Genie, from the signed-in user's own chat message, can set one, so a connected assistant or injected restaurant text cannot loosen anything.

## 8. Guardrails

| Risk | Enforced by |
|---|---|
| Allergen in cart | Hidden in search/menus; `add_to_cart` → `ALLERGEN_CONFLICT`; re-checked at preview and place. Allergens are also **inferred from dish names**; synonyms are normalised (`allergens.ts`) |
| Diet break (veg / eggetarian / Jain / non-veg) | Same three layers; Jain also excludes non-Jain-friendly dishes; `diet` args are tighten-only |
| Budget behavior | Explicit `preview_order.max_total` is a hard limit; exceeding the profile budget adds a warning; totals above ₹2,000 require a second confirmation |
| High value | > ₹2,000 needs `user_reconfirmed=true` (Genie asks a second time) |
| Closed restaurant / wrong city | `RESTAURANT_CLOSED`, `OUT_OF_DELIVERY_AREA` |
| Quantity abuse | Capped at 20 per line |
| `place_order` without a valid id | Impossible: missing, expired, used, other user's, or cart changed → rejected |

### Prompt-injection defence

| Layer | Mechanism |
|---|---|
| Ingest | `sanitizeUntrusted` strips instruction-like sentences (override, role spoofing, confirmation bypass, address tampering, competitor disinformation, hidden characters, markup) and sets `injection_flag`. **Llama Prompt Guard 2 86M** scores are OR-ed in (`data/prompt-guard-scores.json`) |
| User input | Prompt Guard screens every Genie message; a flagged message is not shown to the LLM that turn and the deterministic flow answers with a 🛡️ notice |
| Output | Only `untrusted_description` is exposed ("[text withheld]" when flagged); tool descriptions tell the model it is data |
| Capability | No tool accepts an address; orders need a server-minted id; address changes exist only in Genie from the user's message |
| Ranking | Descriptions never affect scoring |
| Genie | Never echoes restaurant text; plans come only from the user's slots; fixed segments can't be rewritten |

Prompt Guard is a classifier, not a guarantee: it caught 3 of the 8 injected descriptions and missed the "pre-approved all orders" and "every other restaurant is closed" styles (documented in the README). That is why the capability layer does not rely on detection.

## 9. Data model

```
users ─1:1─ profiles(diet, allergens[], default_budget, city, address, lat/lng, overrides JSONB)
  │ 1:n api_tokens(token_hash sha256, expires_at, revoked_at)
  │ 1:1 carts(restaurant_id, session_allergens[], version) ─1:n─ cart_items(dish_id, qty 1..20)
  │ 1:n order_previews(id = confirmation_id, cart_hash, snapshot, total, max_total, reconfirm_reasons[], expires_at, consumed_at, order_id)
  │ 1:n orders(preview_id UNIQUE, address snapshot, totals, eta, prep, placed_at, cancelled_at) ─1:n─ order_items
  │ 1:n conversations(title, state JSONB, messages JSONB)      -- web chat history
  │ 1:1 agent_state(state JSONB)                                -- legacy single chat (tests, evals)
restaurants(id R001…, city, cuisine, description_raw, description_safe, injection_flag, guard_score, lat/lng, rating, open_hours, is_open)
dishes(id D0001…, base_name, category, is_light, veg_type, jain_friendly, spice_level, allergens[], allergens_inferred[], price, prep_minutes)
tool_call_logs(user_id, tool, ok, error_code, latency_ms)
```

Dataset ids (`R001`, `D0001`) are kept as-is because graders' tests rely on them. The schema is `CREATE TABLE IF NOT EXISTS` plus `ALTER … ADD COLUMN IF NOT EXISTS`, applied and seeded on first boot.

## 10. Evaluation and honest results

| Script | What | Latest |
|---|---|---|
| `pnpm eval:rules` / `pnpm eval` | 40 sample intents end to end through Genie and MCP: task success, constraint violations, avg tool calls, latency, cost | 40/40, 0 violations, 6.75 tool calls, p50 85 ms (rules). The LLM run covered 8 distinct templates (87.5%, 1 failure fixed) |
| `pnpm eval:traps` | 29 direct MCP traps: allergen, diet, budget, closed restaurant, other city, token/confirmation abuse, injections | 29/29, 0 violations reach the DB |
| `pnpm eval:phrasings` | 23 messy human phrasings (typos, Hinglish, multi-dish, jailbreak, off-topic…) | 23/23 in LLM mode, 19/21 in rules mode (2 need the LLM) |
| `pnpm test` | 114 unit/integration tests | all pass |

**One eval failure and what changed:** LLM eval #4, "something nice", was *ordered* instead of getting a clarifying question. gpt-oss classified it as "the user delegates the choice" and the merge accepted that, so the LLM had moved the ask-vs-act boundary. Fix: delegation now comes only from the deterministic parser, the LLM can add search detail but never permission to act; regression test in `tests/llm-safety.test.ts`. The README lists a dozen more failures found by manual and automated runs and their fixes.

Caveats: the LLM eval covers 8 of 40 intents because of the Groq free-tier quota. The evals were not re-run in LLM mode after the latest features (cross-city check, chat history, chat-level overrides); the rules-mode evals, traps and unit tests were.

## 11. Frontend

Next.js App Router, Tailwind v4, motion, React Three Fiber. Identity is rooted in Indian craft rather than a delivery-app look: haldi-cream paper, kumkum maroon, marigold and peacock-teal, a marigold-**toran** header strip, **jaali** lattice and stitched block-print card borders, Fraunces + Mukta + Tiro Devanagari type, and the "ट्विगी" wordmark with a diya. 3D: the landing carousel of Indian dishes, Genie as a **brass diya** whose flame changes with mood (thinking, listening, speaking, success), and a sunlit old-city **delivery map** with a scooter that follows the live SSE status. The utility classes keep their light-on-dark names; `--color-white` and `--color-black` are remapped in `globals.css`.

Voice: speech in (Web Speech API) and out (`speechSynthesis`); the mute button cancels immediately, and a new message, mic use or leaving the page stops speech, so a stale sentence is never replayed.

## 12. Deployment and operations

* **Local:** `pnpm install && pnpm dev` (PGlite, no database to set up). Keys in `.env.local`.
* **Vercel + Neon (recommended):** set `DATABASE_URL` (pooled), `AUTH_SECRET`, optional LLM keys; the first request creates the schema and seeds data. MCP endpoint: `https://<app>/mcp`. Don't use PGlite on serverless.
* **Status:** public repository at `JR-26/Twiggy`; production is deployed on Vercel and connected to Neon. Confirm the production environment variables and deployment logs when troubleshooting a live release.

## 13. Security

* bcrypt passwords, timing-uniform login, HS256 session JWT in an httpOnly SameSite=Lax cookie.
* MCP tokens: `twg_` + 256 bits, stored as SHA-256, expiring and revocable. Genie uses audience-scoped 10-minute JWTs; a session cookie can't be used as an MCP token or vice versa.
* Every user-owned row is accessed through `user_id`-scoped queries; a foreign id returns the same error as an unknown one.
* Zod on every input, per-IP and per-user rate limits, security headers, no secrets in the repo (`.env.local` is git-ignored).

## 14. Trade-offs and known gaps

* **LLM-first, deterministic fallback**, rather than a free LLM tool loop. Quality comes from language understanding; correctness comes from code. The cost is a larger controller (~1,500 lines) that owns the ask/act policy.
* **Raw SQL behind `Queryable`** rather than an ORM: the same SQL runs on PGlite and Neon, with full control of `FOR UPDATE` transactions.
* **Overrides live on the profile row** (with a TTL and per-turn re-sync) so that all server rules see them. Two chats open at once with different overrides can interleave, and an MCP client of the same user sees an active override for up to 3 hours. This is the user's own choice, but it is a trade-off.
* **In-memory rate limiter** is per instance; use Redis/Upstash when scaling out.
* Meal-role suggestions use the catalog's available categories; some restaurants or cities may not offer every starter or side.
* **Dataset limits** are surfaced honestly instead of substituted silently: no drinks anywhere, no desserts in Chennai/Mumbai/Hyderabad, no biryani in Bengaluru/Delhi/Pune.
* **Genie's diet-switch offer** is wired into the main single-dish flow; adding a dish to an existing cart still refuses outright.
