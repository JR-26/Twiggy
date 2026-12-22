import { z } from 'zod';
import { createMcpAccessJwt } from '@/server/core/auth';
import { rateLimit } from '@/server/core/ratelimit';
import { getConversation, runTurn, type GenieEvent } from '@/server/agent/controller';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Streams Genie's turn as NDJSON events: text deltas, tool-call trace, cart, preview, order, quick replies. */
export const POST = route(async (req: Request) => {
  const userId = await requireUser(req);
  if (!rateLimit(`chat:${userId}`, 40, 60_000)) return Response.json({ error: { code: 'RATE_LIMITED', message: 'Slow down a little 🙂' } }, { status: 429 });
  const { message, conversation_id } = z.object({ message: z.string().min(1).max(1000), conversation_id: z.string().uuid().optional() }).parse(await req.json());
  const db = await getDb();
  if (conversation_id && !(await getConversation(db, userId, conversation_id))) return Response.json({ error: { code: 'NOT_FOUND', message: 'Chat not found' } }, { status: 404 });
  const auth = req.headers.get('authorization');
  const token = auth?.startsWith('Bearer ') ? auth.slice(7) : await createMcpAccessJwt(userId);
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (e: GenieEvent) => controller.enqueue(enc.encode(JSON.stringify(e) + '\n'));
      try {
        await runTurn({ db, userId, token, message, emit, streamDelayMs: 18, conversationId: conversation_id });
      } catch (e) {
        console.error(e);
        emit({ type: 'text', delta: 'Sorry, something went wrong. Nothing was ordered.' });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
});
