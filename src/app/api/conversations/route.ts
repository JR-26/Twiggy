import { createConversation, listConversations } from '@/server/agent/controller';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';

/** Saved Genie chats, newest first. */
export const GET = route(async (req: Request) => {
  const userId = await requireUser(req);
  const db = await getDb();
  return Response.json({ conversations: await listConversations(db, userId) });
});

/** Starts a fresh chat. */
export const POST = route(async (req: Request) => {
  const userId = await requireUser(req);
  const db = await getDb();
  return Response.json({ id: await createConversation(db, userId) });
});
