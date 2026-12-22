import { llmStatus, poolStatus } from '@/server/agent/llmPool';
import { getDb } from '@/server/db/client';

export const runtime = 'nodejs';

export async function GET() {
  const t0 = Date.now();
  const db = await getDb();
  const [{ n }] = await db.query<{ n: number }>('SELECT count(*)::int n FROM dishes');
  return Response.json({ ok: true, driver: db.driver, dishes: n, db_ms: Date.now() - t0, mcp: '/mcp', version: '1.0.0', llm: { ...llmStatus(), pool: poolStatus() } });
}
