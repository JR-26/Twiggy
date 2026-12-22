import { beforeAll, describe, expect, it } from 'vitest';
import { createMemoryDb, setDbForProcess, type Db } from '../src/server/db/client';
import { createEvalUser } from '../src/server/core/evalToken';
import { openMcpSession } from '../src/server/agent/mcpClient';
import { createGroup, finalizeGroup, groupView, setGroupItem } from '../src/server/core/group';
import { conditionFromCode, forDiet, getWeather, suggestFor } from '../src/server/core/weather';
import { parseMessage } from '../src/server/agent/nlu';

let db: Db;
beforeAll(async () => {
  db = await createMemoryDb();
  setDbForProcess(db);
});

// R006 (Chennai): D0126 Sprouts Chaat (veg), D0127 Paneer Tikka Salad (dairy), D0135 Grilled Chicken Bowl (non-veg), D0137 Quinoa Salad (tree nut)
const host = (extra: Record<string, unknown> = {}) => createEvalUser(db, { diet: 'veg', city: 'Chennai', ...extra });
const code = async (h: { userId: string }) => createGroup(db, h.userId, 'R006');
const rejects = (p: Promise<unknown>, c: string) => expect(p).rejects.toMatchObject({ code: c });

describe('group orders', () => {
  it('applies the HOST\'s diet and allergies to every dish, and the guest\'s own on top', async () => {
    const h = await host({ allergens: ['tree_nut'] });
    const c = await code(h);
    const v = await groupView(db, c);
    const ids = v.menu.map((d) => d.dish_id);
    expect(ids).toContain('D0126');
    expect(ids).not.toContain('D0135'); // non-veg: breaks the host's diet
    expect(ids).not.toContain('D0137'); // tree nut: host allergy
    await rejects(setGroupItem(db, c, { guest: 'Rohan', dish_id: 'D0135', qty: 1, diet: 'nonveg' }), 'DIET_CONFLICT'); // a guest can't loosen the host's diet
    await rejects(setGroupItem(db, c, { guest: 'Rohan', dish_id: 'D0137', qty: 1 }), 'ALLERGEN_CONFLICT');
    await rejects(setGroupItem(db, c, { guest: 'Meera', dish_id: 'D0127', qty: 1, allergens: ['dairy'] }), 'ALLERGEN_CONFLICT'); // guest's own allergy
    expect((await setGroupItem(db, c, { guest: 'Meera', dish_id: 'D0126', qty: 2 })).item_count).toBe(2);
  });

  it('rejects dishes from other restaurants, bad names and absurd quantities', async () => {
    const c = await code(await host());
    await rejects(setGroupItem(db, c, { guest: 'A', dish_id: 'D0001', qty: 1 }), 'NOT_FOUND');
    await rejects(setGroupItem(db, c, { guest: '   ', dish_id: 'D0126', qty: 1 }), 'VALIDATION_ERROR');
    await rejects(setGroupItem(db, c, { guest: 'A', dish_id: 'D0126', qty: 99 }), 'QUANTITY_LIMIT');
  });

  it('does not expose the host\'s personal data on the public link', async () => {
    const h = await host({ allergens: ['peanut'] });
    const text = JSON.stringify(await groupView(db, await code(h)));
    expect(text).not.toMatch(/eval\.twiggy\.local|peanut|address|"diet"/i);
  });

  it('refuses a restaurant in another city', async () => {
    await rejects(createGroup(db, (await host()).userId, 'R001'), 'OUT_OF_DELIVERY_AREA'); // R001 is not in Chennai
  });

  it('finalize: only the host, picks summed per dish, still needs preview → confirmation id; link then closes', async () => {
    const h = await host();
    const c = await code(h);
    await setGroupItem(db, c, { guest: 'Aman', dish_id: 'D0126', qty: 1 });
    await setGroupItem(db, c, { guest: 'Bhavna', dish_id: 'D0126', qty: 2 });
    await setGroupItem(db, c, { guest: 'Bhavna', dish_id: 'D0140', qty: 1 });
    const stranger = await host();
    await rejects(db.tx((q) => finalizeGroup(q, stranger.userId, c)), 'NOT_FOUND'); // same error as an unknown link

    const r = await db.tx((q) => finalizeGroup(q, h.userId, c));
    expect(r.guests).toBe(2);
    expect(r.cart!.items.find((i) => i.dish_id === 'D0126')!.qty).toBe(3);
    expect(r.cart!.item_count).toBe(4);
    await rejects(setGroupItem(db, c, { guest: 'Late', dish_id: 'D0126', qty: 1 }), 'VALIDATION_ERROR'); // closed

    const mcp = await openMcpSession(h.token);
    const pv = await mcp.call<{ confirmation_id: string }>('preview_order', {});
    expect(pv.ok && pv.data.confirmation_id).toMatch(/^cnf_/);
    await mcp.close();
  });
});

describe('weather suggestions', () => {
  it('maps WMO codes to conditions', () => {
    expect([0, 3, 45, 61, 81, 96].map(conditionFromCode)).toEqual(['clear', 'cloudy', 'fog', 'rain', 'rain', 'storm']);
  });

  it('rain → hot street food, heat → light food, cold → rich food; veg users never get meat ideas', () => {
    const w = (temp_c: number, condition: 'rain' | 'clear') => ({ city: 'Chennai', temp_c, condition, description: condition });
    expect(suggestFor(w(27, 'rain'), 15)).toMatchObject({ cuisine: 'Street Food' });
    expect(suggestFor(w(38, 'clear'), 15)).toMatchObject({ cuisine: 'Healthy', light: true });
    expect(suggestFor(w(12, 'clear'), 15)).toMatchObject({ cuisine: 'North Indian' });
    const cold = suggestFor(w(12, 'clear'), 15);
    expect(cold.chips.some((c) => /rogan josh/i.test(c))).toBe(true);
    expect(forDiet(cold, 'veg').chips.some((c) => /rogan josh|chicken/i.test(c))).toBe(false);
    expect(forDiet(cold, 'nonveg').chips).toEqual(cold.chips);
  });

  it('falls back to time of day when the weather is unavailable (never invents a forecast)', async () => {
    const s = suggestFor(null, 8);
    expect(s).toMatchObject({ cuisine: 'South Indian' });
    const failing = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    expect(await getWeather('Pune', failing)).toBeNull();
  });

  it('reads Open-Meteo\'s response', async () => {
    const ok = (async () => new Response(JSON.stringify({ current: { temperature_2m: 27.4, weather_code: 63 } }))) as unknown as typeof fetch;
    expect(await getWeather('Mumbai', ok)).toMatchObject({ city: 'Mumbai', temp_c: 27, condition: 'rain' });
  });
});

describe('bonus intents (rules fallback)', () => {
  it('recognises starting, finishing and checking a group order', () => {
    expect(parseMessage('start a group order from Sweet House 6')).toMatchObject({ intent: 'group', group: 'start' });
    expect(parseMessage('let my friends add items')).toMatchObject({ intent: 'group', group: 'start' });
    expect(parseMessage('everyone is done, place the group order')).toMatchObject({ intent: 'group', group: 'finalize' });
    expect(parseMessage('who has added what')).toMatchObject({ intent: 'group', group: 'status' });
  });
  it('recognises weather-driven requests without hijacking normal orders', () => {
    expect(parseMessage('it is raining, what should I eat')).toMatchObject({ intent: 'order', weather: true });
    expect(parseMessage('hmm what is the weather').intent).toBe('unknown'); // a weather question is not an order
    expect(parseMessage('biryani under 300').weather).toBeFalsy();
  });
});
