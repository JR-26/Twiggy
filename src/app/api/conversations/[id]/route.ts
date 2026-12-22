import { z } from 'zod';
import { deleteConversation, getConversation, loadState } from '@/server/agent/controller';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, ctx: Ctx) => {
  const userId = await requireUser(req);
  const id = z.string().uuid().parse((await ctx.params).id);
  const db = await getDb();
  const convo = await getConversation(db, userId, id);
  if (!convo) return Response.json({ error: { code: 'NOT_FOUND', message: 'Chat not found' } }, { status: 404 });
  const state = await loadState(db, userId, id);
  return Response.json({ ...convo, phase: state.phase, prefs: state.prefs ?? null, group_code: state.group_code ?? null });
});

export const DELETE = route(async (req: Request, ctx: Ctx) => {
  const userId = await requireUser(req);
  const id = z.string().uuid().parse((await ctx.params).id);
  const db = await getDb();
  await deleteConversation(db, userId, id);
  return Response.json({ ok: true });
});
