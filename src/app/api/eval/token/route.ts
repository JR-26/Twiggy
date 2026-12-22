import { createEvalUser } from '@/server/core/evalToken';
import { rateLimit } from '@/server/core/ratelimit';
import { getDb } from '@/server/db/client';
import { route } from '@/server/http';

export const runtime = 'nodejs';

/** Contract for automated tests: creates a fresh user with the given profile and returns an MCP bearer token. */
export const POST = route(async (req: Request) => {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  if (!rateLimit(`evaltoken:${ip}`, 120, 60_000)) return Response.json({ error: { code: 'RATE_LIMITED', message: 'Too many token requests' } }, { status: 429 });
  const body = await req.json().catch(() => {
    throw new SyntaxError('invalid json');
  });
  const { token } = await createEvalUser(await getDb(), body);
  return Response.json({ token }, { headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
});

export const OPTIONS = () =>
  new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } });
