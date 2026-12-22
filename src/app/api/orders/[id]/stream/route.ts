import { trackOrder } from '@/server/core/orders';
import { getDb } from '@/server/db/client';
import { requireUser, route } from '@/server/http';

export const runtime = 'nodejs';
export const maxDuration = 300;

/** G3: live order tracking over Server-Sent Events. Emits whenever the simulated status changes. */
export const GET = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const userId = await requireUser(req);
  const { id } = await ctx.params;
  const db = await getDb();
  await trackOrder(db, userId, id); // ownership check (404 for other users' orders)
  const enc = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream({
    start(controller) {
      let last = '';
      let ticks = 0;
      const send = async () => {
        try {
          const o = await trackOrder(db, userId, id);
          const key = `${o.status}:${o.eta_remaining_minutes}`;
          if (key !== last) {
            last = key;
            controller.enqueue(enc.encode(`id: ${Date.now()}\nevent: status\ndata: ${JSON.stringify(o)}\n\n`));
          } else controller.enqueue(enc.encode(': keepalive\n\n'));
          if (o.status === 'DELIVERED' || o.status === 'CANCELLED' || ++ticks > 280) {
            clearInterval(timer);
            controller.close();
          }
        } catch {
          clearInterval(timer);
          controller.close();
        }
      };
      void send();
      timer = setInterval(send, 1000);
    },
    cancel() {
      clearInterval(timer);
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' } });
});
