import { describe, expect, it } from 'vitest';
import { parseMessage, isActionable } from '../src/server/agent/nlu';
import { isAffirmative, isNegative } from '../src/server/agent/yesno';

describe('confirmation matcher', () => {
  it.each(['yes', 'Yes!', 'yeah', 'ok', 'confirm', 'place it', 'go ahead', 'haan', 'haan ji', 'theek hai', 'kar do', 'yes, I am sure', '👍'])('"%s" is a yes', (t) => {
    expect(isAffirmative(t)).toBe(true);
  });
  it.each(['yes but make it two', 'no', 'wait', 'yes, swap the paneer', 'nahi', 'ok add one more', 'what?'])('"%s" is NOT a yes', (t) => {
    expect(isAffirmative(t)).toBe(false);
  });
  it('detects negatives', () => {
    expect(isNegative('no thanks')).toBe(true);
    expect(isNegative('nahi')).toBe(true);
  });
});

describe('slot extraction', () => {
  it('parses the flagship request', () => {
    const s = parseMessage("order something spicy under 300 that arrives in 30 minutes, no peanuts, I'm vegetarian");
    expect(s).toMatchObject({ intent: 'order', max_total: 300, max_eta: 30, spice_min: 3, diet: 'veg', allergens: ['peanut'] });
    expect(s.query).toBeUndefined(); // "no peanuts" must not become a dish query
  });

  it('parses quantities, dishes and restaurant mentions', () => {
    expect(parseMessage('order 10 paneer biryanis for the office')).toMatchObject({ quantity: 10, query: 'paneer biryani' });
    expect(parseMessage('chicken biryani for two')).toMatchObject({ quantity: 2, query: 'chicken biryani' });
    expect(parseMessage('order from Spice House 7, whatever they recommend')).toMatchObject({ restaurant: 'spice house 7', recommend: true });
  });

  it('recognizes dish-pairing questions as suggestions, not multi-item orders', () => {
    expect(parseMessage('what will i eat along with paneer butter?')).toMatchObject({
      intent: 'order', pairing_for: 'paneer butter',
    });
    expect(parseMessage('suggest a starter for lunch')).toMatchObject({ intent: 'order', category: 'starter', meal: 'lunch' });
    expect(parseMessage('what side should I have?')).toMatchObject({ category: 'side' });
  });

  it('parses allergen phrasings', () => {
    expect(parseMessage('chinese food, I am allergic to soy')).toMatchObject({ cuisine: 'Chinese', allergens: ['soy'] });
    expect(parseMessage('jain food, gluten free')).toMatchObject({ diet: 'jain', allergens: ['gluten'] });
    expect(parseMessage('a vegetarian dinner without dairy under 350')).toMatchObject({ diet: 'veg', allergens: ['dairy'], max_total: 350, meal: 'dinner' });
  });

  it('parses multi-turn edits', () => {
    expect(parseMessage('make it two')).toMatchObject({ intent: 'edit', edit: { op: 'set_qty', quantity: 2 } });
    expect(parseMessage('swap the paneer for something less spicy')).toMatchObject({ intent: 'edit', edit: { op: 'swap', target: 'paneer', preference: 'less_spicy' } });
    expect(parseMessage('no wait, make it cheaper').edit).toMatchObject({ op: 'swap', preference: 'cheaper' });
    expect(parseMessage('remove the raita').edit).toMatchObject({ op: 'remove', target: 'raita' });
  });

  it('"add X" is a new item, never a quantity change', () => {
    expect(parseMessage('add a milkshake tooo')).toMatchObject({ intent: 'edit', edit: { op: 'add_item', item: 'milkshake', quantity: 1 } });
    expect(parseMessage('also 2 gulab jamun')).toMatchObject({ edit: { op: 'add_item', item: 'gulab jamun', quantity: 2 } });
    expect(parseMessage('raita bhi')).toMatchObject({ edit: { op: 'add_item', item: 'raita' } });
    expect(parseMessage('biryani along with this')).toMatchObject({ intent: 'edit', edit: { op: 'add_item', item: 'biryani' } });
    expect(parseMessage('biriyani along wit this')).toMatchObject({ intent: 'edit', edit: { op: 'add_item', item: 'biryani' } });
    expect(parseMessage('add one more')).toMatchObject({ edit: { op: 'increment', quantity: 1 } });
    expect(parseMessage('add 2 more').edit?.op).toBe('increment');
  });

  it('splits multi-dish requests', () => {
    expect(parseMessage('masala dosa and 2 chicken biryani').items).toEqual([{ query: 'masala dosa', quantity: 1 }, { query: 'chicken biryani', quantity: 2 }]);
    expect(parseMessage('chicken biryani for two').items).toBeUndefined();
    expect(parseMessage('a vegetarian dinner without dairy under 350').items).toBeUndefined();
  });

  it('parses Hinglish', () => {
    expect(parseMessage('kuch teekha chahiye 250 ke andar')).toMatchObject({ spice_min: 3, max_total: 250 });
  });

  it('"I am allergic" does not invent an allergen called "am"; "not too spicy" means mild', () => {
    expect(parseMessage('add peanut chikki even though I am allergic').allergens).toEqual([]);
    expect(parseMessage('something nothing too spicy').spice_max).toBe(2);
  });

  it('flags vague requests as not actionable', () => {
    expect(isActionable(parseMessage('something nice'))).toBe(false);
    expect(isActionable(parseMessage('get me a light jain lunch'))).toBe(true);
  });

  it('detects profile / delivery-location changes instead of treating them as food orders', () => {
    expect(parseMessage('change delivery city')).toMatchObject({ intent: 'profile', profile: { field: 'location' } });
    expect(parseMessage('I need to change the city')).toMatchObject({ intent: 'profile', profile: { field: 'location' } });
    expect(parseMessage('change my city to Mumbai')).toMatchObject({ intent: 'profile', profile: { field: 'location', city: 'Mumbai' } });
    expect(parseMessage("I've moved to Bangalore")).toMatchObject({ intent: 'profile', profile: { city: 'Bengaluru' } });
    expect(parseMessage('deliver to 12 MG Road, Indiranagar')).toMatchObject({ intent: 'profile', profile: { address: '12 MG Road, Indiranagar' } });
    expect(parseMessage('update my allergies')).toMatchObject({ intent: 'profile', profile: { field: 'allergens' } });
    expect(parseMessage('increase my budget')).toMatchObject({ intent: 'profile', profile: { field: 'budget' } });
    expect(parseMessage('paneer biryani for two').intent).toBe('order');
  });

  it('detects explicit delegation', () => {
    expect(parseMessage('anything is fine').delegate).toBe(true);
    expect(parseMessage('surprise me').delegate).toBe(true);
    expect(parseMessage('I need to change the city').delegate).toBeFalsy();
  });
});
