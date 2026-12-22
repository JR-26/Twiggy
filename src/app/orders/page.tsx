'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { motion } from 'motion/react';
import { Nav, useMe } from '@/components/ui/Nav';
import { rupees } from '@/components/ui/Md';

interface Order { order_id: string; status: string; total: number; placed_at: string; restaurant: { name: string }; items: { name: string; qty: number }[]; eta_remaining_minutes: number }

const COLORS: Record<string, string> = { DELIVERED: 'text-emerald-300', CANCELLED: 'text-rose-300', OUT_FOR_DELIVERY: 'text-sky-300' };

export default function OrdersPage() {
  const me = useMe();
  const router = useRouter();
  const [orders, setOrders] = useState<Order[] | null>(null);
  useEffect(() => {
    if (me === null) router.replace('/login?next=/orders');
    if (me) fetch('/api/v1/orders').then((r) => r.json()).then((d) => setOrders(d.orders));
  }, [me, router]);
  return (
    <main className="aurora min-h-screen">
      <Nav me={me} />
      <div className="mx-auto max-w-3xl space-y-3 px-4 py-6">
        <h1 className="mb-4 text-3xl font-semibold">Your orders</h1>
        {orders?.length === 0 && <p className="text-white/50">No orders yet — ask Genie for something tasty.</p>}
        {orders?.map((o, i) => (
          <motion.div key={o.order_id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }} className="glass rounded-2xl p-4">
            <div className="flex items-center justify-between">
              <p className="font-medium">{o.restaurant.name}</p>
              <span className={`text-sm ${COLORS[o.status] ?? 'text-orange-200'}`}>{o.status.replaceAll('_', ' ').toLowerCase()}</span>
            </div>
            <p className="mt-1 text-sm text-white/60">{o.items.map((x) => `${x.qty}× ${x.name}`).join(', ')}</p>
            <p className="mt-1 text-xs text-white/40">{new Date(o.placed_at).toLocaleString()} · {rupees(o.total)} · #{o.order_id.slice(0, 8)}</p>
          </motion.div>
        ))}
      </div>
    </main>
  );
}
