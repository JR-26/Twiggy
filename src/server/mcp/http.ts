import { createMcpHandler } from '@modelcontextprotocol/server';
import { verifyApiToken } from '../core/auth';
import { getDb } from '../db/client';
import { buildTwiggyServer } from './server';
import { rateLimit } from '../core/ratelimit';

const g = globalThis as unknown as { __twiggyMcp?: ReturnType<typeof createMcpHandler> };

function handler() {
  g.__twiggyMcp ??= createMcpHandler(
    async ({ authInfo }) => {
      const db = await getDb();
      const userId = authInfo?.clientId;
      if (!userId) throw new Error('unauthenticated');
      return buildTwiggyServer(db, userId, (tool, ok, code, ms) => {
        void db.query('INSERT INTO tool_call_logs (user_id,tool,ok,error_code,latency_ms) VALUES ($1,$2,$3,$4,$5)', [userId, tool, ok, code, ms]).catch(() => undefined);
      });
    },
    { onerror: (e) => console.error('[mcp]', e.message) },
  );
  return g.__twiggyMcp;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
};

function withCors(res: Response) {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) h.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

export function unauthorized(req: Request, message = 'Missing or invalid bearer token') {
  const origin = new URL(req.url).origin;
  return withCors(
    Response.json(
      { jsonrpc: '2.0', error: { code: -32001, message: `${message}. Get a token via POST /api/eval/token or the Profile page.` }, id: null },
      { status: 401, headers: { 'WWW-Authenticate': `Bearer realm="twiggy", resource_metadata="${origin}/.well-known/oauth-protected-resource"` } },
    ),
  );
}

export async function handleMcp(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const auth = req.headers.get('authorization') ?? '';
  const m = /^Bearer\s+(\S+)$/i.exec(auth);
  if (!m) return unauthorized(req);
  const db = await getDb();
  const v = await verifyApiToken(db, m[1]);
  if (!v) return unauthorized(req, 'Invalid or expired bearer token');
  if (!rateLimit(`mcp:${v.userId}`, 120, 60_000)) {
    return withCors(Response.json({ jsonrpc: '2.0', error: { code: -32029, message: 'Rate limit exceeded (120 calls/min).' }, id: null }, { status: 429 }));
  }
  const res = await handler().fetch(req, { authInfo: { token: m[1], clientId: v.userId, scopes: ['orders'], expiresAt: v.expiresAt } });
  return withCors(res);
}
