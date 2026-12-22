import { z } from 'zod';
import { issueApiToken, listApiTokens } from '@/server/core/auth';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

export const GET = route(async (req: Request) => Response.json({ tokens: await listApiTokens(await getDb(), await requireUser(req)) }));

/** Issues an MCP bearer token. The raw token is shown exactly once. */
export const POST = route(async (req: Request) => {
  const userId = await requireUser(req);
  const { name } = z.object({ name: z.string().max(40).optional() }).parse(await req.json().catch(() => ({})));
  const token = await issueApiToken(await getDb(), userId, name || 'mcp', 30);
  return Response.json({ token }, { status: 201 });
});
