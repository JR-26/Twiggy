import { normalizeAllergen, type Allergen } from '../core/allergens';
import type { Diet } from '../core/guardrails';
import { normalizeCity, type Category } from '../core/taxonomy';

export type EditOp =
  | { op: 'set_qty'; quantity: number; target?: string }
  | { op: 'increment'; quantity: number; target?: string }
  | { op: 'remove'; target?: string }
  | { op: 'swap'; target?: string; preference: 'less_spicy' | 'spicier' | 'cheaper' | 'faster' | 'different' }
  | { op: 'clear' }
  | { op: 'add_item'; item: string; quantity: number };

export type Intent = 'order' | 'edit' | 'track' | 'cancel_order' | 'usual' | 'greeting' | 'help' | 'view_cart' | 'checkout' | 'profile' | 'group' | 'unknown';

export interface ProfileChange {
  field: 'location' | 'diet' | 'allergens' | 'budget';
  city?: string;
  address?: string;
  /** New diet or budget for this chat, when the user states one ("non-veg today", "budget 800 this time"). */
  diet?: Diet;
  budget?: number;
}

export function findDiet(t: string): Diet | undefined {
  if (/\bnon[- ]?veg(etarian)?\b|\bnonveg\b/i.test(t)) return 'nonveg';
  if (/\bjain\b/i.test(t)) return 'jain';
  if (/\begg(etarian|s)?\b/i.test(t)) return 'eggetarian';
  if (/\bveg(etarian)?\b/i.test(t)) return 'veg';
  return undefined;
}

export interface Slots {
  intent: Intent;
  profile?: ProfileChange;
  /** 1-based number picked from the options Genie just offered (LLM only). */
  choose_option?: number;
  /** The user's pure yes/no to Genie's last question (LLM only). */
  answer?: 'yes' | 'no';
  /** Language the user wrote in (LLM only): replies mirror it. */
  language?: 'english' | 'hinglish' | 'hindi';
  /** The user explicitly handed the choice to Genie ("anything", "surprise me", "you choose"). */
  delegate?: boolean;
  query?: string;
  /** A main dish the user wants accompaniment suggestions for; this is not an order request. */
  pairing_for?: string;
  cuisine?: string;
  category?: Category;
  meal?: 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'dessert';
  quantity?: number;
  max_total?: number;
  max_eta?: number;
  spice_min?: number;
  spice_max?: number;
  light?: boolean;
  diet?: Diet;
  allergens: Allergen[];
  restaurant?: string;
  edit?: EditOp;
  /** Two or more dishes requested at once. */
  items?: { query: string; quantity: number }[];
  /** A served city the user named inside a food request ("mutton biryani in Bangalore"). */
  order_city?: string;
  /** Group order: start a shared link, place the group's order, or show who added what. */
  group?: 'start' | 'finalize' | 'status';
  /** The user wants a suggestion based on today's weather. */
  weather?: boolean;
  recommend?: boolean;
  fast?: boolean;
  cheap?: boolean;
  hinglish?: boolean;
}

const NUM_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, single: 1, ek: 1, two: 2, couple: 2, double: 2, do: 2, pair: 2, three: 3, teen: 3, four: 4, char: 4, five: 5, paanch: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20,
};
const NUM = '(\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|couple|double|ek|teen|char|paanch)';
const toNum = (s: string) => (/^\d+$/.test(s) ? Number(s) : NUM_WORDS[s.toLowerCase()]);

const CUISINE_WORDS: [RegExp, string][] = [
  [/\bchinese|indo[- ]chinese|chowmein|manchurian\b/i, 'Chinese'],
  [/\bsouth indian|dosa|idli|udupi\b/i, 'South Indian'],
  [/\bnorth indian|punjabi|mughlai\b/i, 'North Indian'],
  [/\bstreet food|chaat\b/i, 'Street Food'],
  [/\bhealthy|salad|diet food\b/i, 'Healthy'],
  [/\bsea ?food\b/i, 'Seafood'],
  [/\bbiryani place|biryani joint\b/i, 'Biryani'],
];

/** Vocabulary of dish words in the catalog, used to build search queries from free text. */
export const FOOD_WORDS = new Set(
  ('paratha bhel puri butter chicken butter chettinad kathi roll chilli paneer chocolate brownie chole bhature crab masala dabeli dal makhani egg biryani fried rice fish fry fruit custard grilled bowl gulab jamun hyderabadi idli sambar jeera kadai kung pao lemon dosa medu vada millet khichdi mutton pani pav bhaji peanut chikki prawn curry quinoa salad rasmalai rava upma rogan josh schezwan sprouts chaat thali noodles hakka manchurian veg tikka mysore aloo noodle rice curry biryani paneer chicken mutton fish prawn egg dal')
    .split(' '),
);

const DISH_STOP = new Set(['veg', 'masala', 'egg']);

/** Words that appear next to "allergic"/"allergy" but are never allergens ("I am allergic", "very allergic"). */
const NOT_ALLERGENS = new Set(['i', 'am', 'im', "i'm", 'is', 'are', 'was', 'be', 'so', 'very', 'really', 'severely', 'also', 'not', 'an', 'a', 'the', 'me', 'my', 'have', 'has', 'food', 'any', 'some', 'no', 'mild', 'severe', 'bad']);

function singular(t: string) {
  if (t === 'biryanis' || t === 'biriyanis') return 'biryani';
  if (t === 'biriyani') return 'biryani';
  if (t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 4 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}

/** Finds one of the 6 served cities (with aliases) anywhere in free text. */
export function findCity(raw: string): string | undefined {
  const words = raw.toLowerCase().replace(/[^a-z ]+/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const two = i + 1 < words.length ? normalizeCity(`${words[i]} ${words[i + 1]}`) : null;
    if (two) return two;
    const one = normalizeCity(words[i]);
    if (one) return one;
  }
  return undefined;
}

/** Detects "change my city / address / diet / allergies / budget" requests. */
export function parseProfileChange(raw: string): ProfileChange | undefined {
  const t = ` ${raw.toLowerCase().replace(/[’']/g, "'")} `;
  const verb = '(change|update|switch|set|edit|modify|correct|fix|badlo|badal|make)';
  const dietWord = '(non[- ]?veg(etarian)?|nonveg|vegetarian|veg|jain|eggetarian|egg)';
  const when = '(today|tonight|now|for now|this time|this once|for this (order|chat|meal)|aaj)';
  if (new RegExp(`\\b${verb}\\b.{0,30}\\bdiet\\b|\\bdiet\\b.{0,15}\\b${verb}\\b`).test(t)) return { field: 'diet', diet: findDiet(t) };
  if (new RegExp(`\\b${verb}\\b.{0,20}\\b(me|it|this|us)\\b.{0,12}\\b${dietWord}\\b|\\b${verb}\\b.{0,12}\\bto\\b.{0,6}\\b${dietWord}\\b|\\b${when}\\b.{0,25}\\b(i('| a)?m|i am|we('| a)?re|eating|having)\\b.{0,15}\\b${dietWord}\\b|\\b(i('| a)?m|i am|we('| a)?re|eating|having)\\b.{0,15}\\b${dietWord}\\b.{0,15}\\b${when}\\b`).test(t) && !/\b(order|want|get|give|find|need|bhej|chahiye)\b.{0,40}\b(biryani|dosa|paneer|pizza|burger|thali|curry|meal|food|dish)/.test(t)) return { field: 'diet', diet: findDiet(t) };
  if (new RegExp(`\\b(${verb.slice(1, -1)}|add|remove)\\b.{0,30}\\ballerg`).test(t)) return { field: 'allergens' };
  if (new RegExp(`\\b(${verb.slice(1, -1)}|increase|raise|lower|reduce)\\b.{0,30}\\b(default )?budget\\b`).test(t)) {
    const amt = /(?:₹|rs\.?\s*|rupees\s*)?\b(\d{2,6})\b/.exec(t.replace(/,/g, ''));
    return { field: 'budget', budget: amt ? Number(amt[1]) : undefined };
  }
  if (new RegExp(`\\bbudget\\b.{0,20}\\b(is|to|=|of)\\b.{0,8}\\d{2,6}\\b.{0,20}\\b${when}\\b|\\b${when}\\b.{0,25}\\bbudget\\b.{0,15}\\d{2,6}`).test(t)) {
    const amt = /\b(\d{2,6})\b/.exec(t.replace(/,/g, ''));
    return { field: 'budget', budget: amt ? Number(amt[1]) : undefined };
  }
  const location =
    new RegExp(`\\b${verb}\\b.{0,30}\\b(city|location|address|area|delivery (address|location|city|place))\\b`).test(t) ||
    /\b(city|location|address)\b.{0,15}\b(change|update|badlo)\b/.test(t) ||
    /\b(i('| a)?m|i'?ve|i have|we('| a)?re|we'?ve|we have)\s+(now\s+|just\s+)?(moved|shifted|relocated)\b/.test(t) ||
    /\bdeliver(y)?\s+(it\s+)?to\s+(?!me\b)/.test(t) ||
    /\b(i('| a)?m|we('| a)?re)\s+(now\s+|currently\s+)?in\s+[a-z]+/.test(t) && !!findCity(t);
  if (!location) return undefined;
  const city = findCity(t);
  const addr = /\b(?:address|deliver(?:y)?(?: it)?)\s+(?:to|is|as|=|:)\s+(.{4,160}?)\s*[.!]?\s*$/i.exec(raw.trim());
  let address = addr?.[1]?.trim();
  if (address && normalizeCity(address)) address = undefined; // just a city, not a street address
  return { field: 'location', city, address };
}

export function parseMessage(raw: string): Slots {
  const profile = parseProfileChange(raw);
  if (profile) return { intent: 'profile', profile, allergens: [] };
  let text = ` ${raw.toLowerCase().replace(/[’']/g, "'").replace(/₹\s*/g, '₹')} `;
  const s: Slots = { intent: 'unknown', allergens: [] };
  s.delegate = /\b(anything|whatever|you (choose|decide|pick)|surprise me|up to you|your (call|choice|pick)|kuch bhi|koi bhi|any ?thing is fine|don'?t care)\b/.test(text);
  s.hinglish = /\b(haan|nahi|kuch|khana|mujhe|chahiye|kar do|teekha|jaldi|sasta|accha|yaar|wala|aur|bhi)\b/.test(text);

  // Restaurant mention: "from Spice House 7"
  const rm = /\bfrom\s+([a-z][a-z0-9&' ]{2,40}?)(?=\s*(?:,|\.|!|\?|$| and | whatever| please| for | under | with | that ))/i.exec(text);
  if (rm && !/^(the )?(menu|there|here|anywhere|somewhere|any ?where|my usual|last time|them)\b/.test(rm[1].trim())) {
    s.restaurant = rm[1].trim();
    text = text.replace(rm[0], ' ');
  }
  if (/whatever (they|you) recommend|chef'?s special|your (pick|choice|recommendation)|surprise me|recommend/.test(text)) s.recommend = true;

  // Budget and time constraints (strip them so numbers aren't read as quantities)
  const price = /(?:under|below|less than|within|upto|up to|max(?:imum)?|budget(?: of| is)?|not more than|no more than|cheaper than|<|andar|tak)\s*(?:rs\.?|inr|₹)?\s*(\d{2,6})\s*(?:rs|rupees|bucks|₹)?/.exec(text)
    ?? /(?:rs\.?|₹|inr)\s?(\d{2,6})\s*(?:budget|max|limit|tak|ke andar)/.exec(text)
    ?? /(\d{2,6})\s*(?:rs|rupees|₹)?\s*(?:ke andar|tak|or less|max|budget)/.exec(text);
  if (price) { s.max_total = Number(price[1]); text = text.replace(price[0], ' '); }
  const time = /(?:in|within|under|less than|by|arrives in|delivered in|ke andar)\s*(\d{1,3})\s*(?:min|mins|minutes|minute)\b/.exec(text)
    ?? /(\d{1,3})\s*(?:min|mins|minutes)\s*(?:me|mein|ke andar|or less|max)/.exec(text);
  if (time) { s.max_eta = Number(time[1]); text = text.replace(time[0], ' '); }
  else if (/\b(fast|quick|quickly|asap|hurry|jaldi|urgent)\b/.test(text)) s.fast = true;
  if (/\b(cheap|cheapest|budget|sasta|affordable|pocket friendly)\b/.test(text) && !s.max_total) s.cheap = true;

  // Diet (request-level constraints can only tighten the profile)
  if (/\bjain\b/.test(text)) s.diet = 'jain';
  else if (/\bvegan\b/.test(text)) { s.diet = 'veg'; s.allergens.push('dairy', 'egg'); }
  else if (/\b(i'?m|i am|am|we are|we're)\s+(a\s+)?(vegetarian|veg)\b|\bvegetarian\b|\bpure veg\b|\bveg only\b|\bonly veg\b|\bshakahari\b|(?<!non[- ]?)\bveg\b/.test(text)) s.diet = 'veg';
  else if (/\beggetarian\b/.test(text)) s.diet = 'eggetarian';

  // Allergens: "no peanuts", "without dairy", "gluten free", "allergic to soy", "nut allergy"
  const allergenPhrases = [
    ...text.matchAll(/\b(?:no|without|avoid|skip|nothing with|free of|exclude|bina)\s+([a-z_ -]{2,20}?)(?=[,.!?]| and | please|\s*$| i | that | under | in )/g),
    ...text.matchAll(/\ballergic to\s+([a-z_ -]{2,20}?)(?=[,.!?]| and | please|\s*$| so | i )/g),
    ...text.matchAll(/\b([a-z_]{2,12})[- ]free\b/g),
    ...text.matchAll(/\b([a-z_]{2,12}(?: nut)?) allerg(?:y|ies|ic)\b/g),
  ];
  for (const m of allergenPhrases) {
    for (const part of m[1].split(/,| or | and /)) {
      const p = part.trim();
      if (NOT_ALLERGENS.has(p)) continue;
      const norm = normalizeAllergen(p);
      const explicit = /allergic|allerg/.test(m[0]);
      for (const a of norm) if (!a.startsWith('other:') || (explicit && p.length > 2)) s.allergens.push(a);
    }
  }
  s.allergens = [...new Set(s.allergens)];
  // Allergen phrases must not leak into the dish query ("no peanuts" ≠ "peanut chikki").
  for (const m of allergenPhrases) if (s.allergens.length) text = text.replace(m[0], ' ');

  // Spice
  if (/\b(not|non|less|low|mild|no|kam|zero)[- ]?(spicy|spice|teekha|tikha|hot)\b|\b(not|nothing|nahi|na) (too|very|that|so|zyada|jyada) (spicy|hot|teekha|tikha)\b|\bmild\b|\bbland\b/.test(text)) s.spice_max = 2;
  else if (/\b(very|extra|super|really|too|bahut|ekdum)\s+(spicy|hot|teekha|tikha)\b|\bfiery\b/.test(text)) s.spice_min = 4;
  else if (/\b(spicy|teekha|tikha|chatpata)\b/.test(text)) s.spice_min = 3;
  if (/\blight\b|\bhalka\b|\bhealthy\b|\bnot heavy\b/.test(text)) s.light = true;

  // Meal / category
  if (/\b(dessert|desserts|sweet|sweets|meetha|mithai)\b/.test(text)) { s.category = 'dessert'; s.meal = 'dessert'; }
  else if (/\b(starter|starters|appetizer|appetisers?)\b/.test(text)) s.category = 'starter';
  else if (/\b(side|side dish|accompaniment)\b/.test(text)) s.category = 'side';
  else if (/\b(breakfast|nashta)\b/.test(text)) s.meal = 'breakfast';
  else if (/\b(snack|snacks|evening snack)\b/.test(text)) { s.category = 'snack'; s.meal = 'snack'; }
  else if (/\blunch\b/.test(text)) s.meal = 'lunch';
  else if (/\b(dinner|supper)\b/.test(text)) s.meal = 'dinner';
  if (/\b(breakfast|nashta)\b/.test(text)) s.meal = 'breakfast';
  else if (/\blunch\b/.test(text)) s.meal = 'lunch';
  else if (/\b(dinner|supper)\b/.test(text)) s.meal = 'dinner';

  const pairing = /\b(?:what|which|suggest|recommend|can i|what can i)\b.{0,60}\b(?:along\s+with|with)\s+([^?!.,]+)/i.exec(raw);
  if (pairing) {
    const words = pairing[1].toLowerCase().replace(/[^a-z ]+/g, ' ').split(/\s+/).map(singular).filter((w) => FOOD_WORDS.has(w));
    if (words.length) s.pairing_for = [...new Set(words)].join(' ');
  }

  for (const [re, c] of CUISINE_WORDS) if (re.test(text)) { s.cuisine = c; break; }

  // Edit operations on the current cart
  const addItem = parseAddItem(raw);
  const setQty = new RegExp(`\\b(?:make it|make that|change (?:it|that|qty|quantity) to|i want|actually)\\s+${NUM}\\b(?!\\s*(?:min|rs|₹))`).exec(text);
  const incr = new RegExp(`\\b(?:add|one more|another)\\s*${NUM}?\\s*(?:more)?\\b`).exec(text);
  const swap = /\b(swap|replace|change|switch)\b(?:\s+the)?\s*([a-z ]{0,30}?)\s*(?:for|with|to)\s+(?:something|anything|a|one)?\s*(less spicy|milder|not spicy|spicier|more spicy|cheaper|faster|quicker|different|else)/.exec(text)
    ?? /\b(something|anything|one)\s+(less spicy|milder|spicier|cheaper|faster|different)\b/.exec(text);
  const remove = /\b(remove|drop|delete|take out|hata do|hatao)\s+(?:the\s+)?([a-z ]{2,30}?)(?=[,.!?]|\s*$| from)/.exec(text);
  if (/\b(clear|empty|reset)\s+(?:the\s+|my\s+)?cart\b|\bstart over\b/.test(text)) s.edit = { op: 'clear' };
  else if (addItem) s.edit = addItem;
  else if (swap) {
    const prefRaw = swap[3] ?? swap[2];
    const preference = /less|mild|not/.test(prefRaw) ? 'less_spicy' : /spic/.test(prefRaw) ? 'spicier' : /cheap/.test(prefRaw) ? 'cheaper' : /fast|quick/.test(prefRaw) ? 'faster' : 'different';
    const target = swap[3] ? swap[2]?.trim() : undefined;
    s.edit = { op: 'swap', target: target || undefined, preference };
  } else if (remove) s.edit = { op: 'remove', target: remove[2].trim() };
  else if (setQty && toNum(setQty[1])) s.edit = { op: 'set_qty', quantity: toNum(setQty[1]) };
  else if (/\bone more\b|\banother one\b|\bek aur\b/.test(text)) s.edit = { op: 'increment', quantity: 1 };
  else if (incr && incr[1] && /\bmore\b/.test(text)) s.edit = { op: 'increment', quantity: toNum(incr[1]) ?? 1 };
  else if (/\b(less spicy|milder|not so spicy|kam teekha)\b/.test(text) && !/\b(order|get me|want)\b/.test(text)) s.edit = { op: 'swap', preference: 'less_spicy' };
  else if (/^\s*(cheaper|something cheaper|too expensive)\b|\b(make it|something|anything|go|option|one)\s+(cheaper|less expensive)\b|\btoo (expensive|costly|pricey)\b|\bsasta\b/.test(text)) s.edit = { op: 'swap', preference: 'cheaper' };
  else if (/\b(make it|something|anything)\s+(spicier|more spicy)\b/.test(text)) s.edit = { op: 'swap', preference: 'spicier' };

  // Quantity: "10 paneer biryanis", "for two", "x2"
  const forN = new RegExp(`\\bfor\\s+${NUM}(?:\\s+(?:people|persons|of us|log))?\\b`).exec(text);
  const lead = new RegExp(`\\b${NUM}\\s+(?:plates?\\s+(?:of\\s+)?|x\\s+)?([a-z]{3,})`).exec(text);
  const times = /\bx\s?(\d{1,2})\b|\b(\d{1,2})\s?x\b/.exec(text);
  if (forN && toNum(forN[1])) s.quantity = toNum(forN[1]);
  else if (times) s.quantity = Number(times[1] ?? times[2]);
  else if (lead && toNum(lead[1]) && FOOD_WORDS.has(singular(lead[2])) && !s.edit) s.quantity = toNum(lead[1]);

  // Food words → search query
  const words = text.replace(/[^a-z ]+/g, ' ').split(/\s+/).filter(Boolean).map(singular);
  const food = words.filter((w) => FOOD_WORDS.has(w));
  const meaningful = food.filter((w) => !DISH_STOP.has(w) || food.length > 1);
  if (meaningful.length) s.query = [...new Set(food)].join(' ');

  // Several dishes in one request: "masala dosa and 2 paneer biryani"
  const items = parseItems(text);
  if (items.length >= 2 && !s.edit) s.items = items;

  // Intent
  const groupStart = /\b(start|create|begin|open|make|new|set ?up|host)\b.{0,20}\bgroup\b|\bgroup (order|ordering)\b.{0,20}\b(from|at|for|with)\b|\b(order|eat|dinner|lunch)\b.{0,25}\b(together )?with (my )?(friends|colleagues|team|family|roommates)\b|\b(share|shared)\b.{0,15}\blink\b|\bfriends?\b.{0,30}\badd\b.{0,25}\b(items|dishes|food|their)\b|\bgroup order\b/.test(text);
  const groupFinalize = /\b(place|finish|finali[sz]e|close|checkout|check out|done with|submit)\b.{0,25}\bgroup\b|\bgroup\b.{0,25}\b(done|ready|finali[sz]e|place|checkout|order now)\b|\beveryone('s| has| is)?\s+(done|added|ordered)\b|\ball (my )?friends? (have )?added\b/.test(text);
  const groupStatus = /\bgroup\b.{0,20}\b(status|so far)\b|\bwho('s| has| have)?\b.{0,12}\b(added|ordered)\b/.test(text);
  s.weather = /\b(weather|raining|rainy|rain|baarish|barish|monsoon|thand|thandi|garmi|cold outside|hot outside|this heat)\b/.test(text);
  if (groupStatus) { s.group = 'status'; s.intent = 'group'; }
  else if (groupStart && !groupFinalize) { s.group = 'start'; s.intent = 'group'; }
  else if (groupFinalize) { s.group = 'finalize'; s.intent = 'group'; }
  else if (/\b(where is|where's|track|status of|kahan hai|kab aayega|how long)\b.*\b(order|food|it)\b|\btrack\b/.test(text)) s.intent = 'track';
  else if (/\bcancel\b.*\border\b|\border\b.*\bcancel\b/.test(text)) s.intent = 'cancel_order';
  else if (/\b(my usual|the usual|same as last time|repeat (my )?(last )?order|reorder|order again)\b/.test(text)) s.intent = 'usual';
  else if (/\b(show|view|what'?s in|see)\b.*\bcart\b/.test(text)) s.intent = 'view_cart';
  else if (/\b(checkout|check out|place (the |my )?order|proceed|i'?m done|that'?s all|bas)\b/.test(text) && !s.query) s.intent = 'checkout';
  else if (s.edit && !s.query && !s.cuisine && !s.category) s.intent = 'edit';
  else if (s.edit && s.edit.op !== 'set_qty' && s.edit.op !== 'increment') s.intent = 'edit';
  else if (s.query || s.cuisine || s.category || s.meal || s.restaurant || s.spice_min != null || s.spice_max != null || s.light || s.recommend || s.max_total || s.max_eta || s.diet || s.allergens.length || /\b(order|hungry|bhook|khana|food|eat|meal)\b/.test(text)) s.intent = 'order';
  else if (/^\s*(hi|hello|hey|namaste|yo|hola|good (morning|evening|afternoon))\b/.test(text)) s.intent = 'greeting';
  else if (/\b(help|what can you do)\b/.test(text)) s.intent = 'help';
  else if (s.weather && /\b(eat|food|order|suggest|recommend|craving|craving|hungry|bhook|khana|khaane|snack|snacks|get me|what should i|have|kuch|something)\b/.test(text)) s.intent = 'order';
  return s;
}

/** Does the request carry enough signal to act on, or must Genie ask one clarifying question? */
export function isActionable(s: Slots) {
  // A budget or speed limit is enough to pick on ("cheap and quick under 150"); only a totally open request needs a question.
  return Boolean(s.max_total || s.max_eta || s.cheap || s.fast || s.items?.length || s.query || s.cuisine || s.category || s.meal || s.restaurant || s.spice_min != null || s.spice_max != null || s.light || s.diet || s.allergens.length);
}

const FILLER = new Set(['a', 'an', 'the', 'some', 'one', 'my', 'me', 'please', 'pls', 'also', 'too', 'extra', 'more', 'of', 'with', 'wit', 'along', 'together', 'it', 'this', 'that', 'and', 'ek', 'aur', 'bhi', 'plate', 'plates', 'order', 'cart', 'to', 'in', 'for']);

/** Food-ish words of a phrase, singularised ("2 masala dosas" → ["masala", "dosa"]). */
export function phraseWords(phrase: string) {
  return phrase.toLowerCase().replace(/[^a-z ]+/g, ' ').split(/\s+/).filter((w) => w && !FILLER.has(w) && !NUM_WORDS[w]).map(singular);
}

/**
 * "add a milkshake too", "also get me gulab jamun", "raita bhi", "2 idli as well" → add a NEW item to the cart.
 * Returns undefined for quantity edits on the existing item ("add one more", "add 2 more").
 */
export function parseAddItem(raw: string): EditOp | undefined {
  const t = ` ${raw.toLowerCase().replace(/[’']/g, "'").replace(/\bwit\b/g, 'with').replace(/[!?.]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const m =
    /^\s(?:(?:and|also|plus|aur)\s)?(?:(?:can you|could you|please|pls|just)\s)*(?:add|include|throw in|put in|chuck in)\s(.+?)\s$/.exec(t) ??
    /^\s(?:and\s|plus\s)?(?:also|aur|plus)\s(?:(?:get|order|want|need|add)\s)?(?:me\s)?(.+?)\s$/.exec(t) ??
    /^\s(?:(?:i want|i'd like|i would like|get me|give me|and)\s)?(.+?)\s+(?:along\s+)?with\s+(?:this|that|it|the current order)\s$/.exec(t) ??
    /^\s(?:(?:i want|i'd like|i would like|get me|give me|and)\s)?(.+?)\s(?:too+|as well|bhi|also|on the side)\s$/.exec(t);
  if (!m) return undefined;
  let item = m[1]
    .replace(/\b(too+|as well|also|bhi|please|pls|on the side)\b/g, ' ')
    .replace(/\b(?:along\s+)?with\s+(?:this|that|it|the current order)\b/g, ' ')
    .replace(/\bbiriyani\b/gi, 'biryani')
    .replace(/\b(to|in|into)\s+(it|the order|my order|the cart|my cart|cart|this order)\b/g, ' ')
    .replace(/\b(with (it|that|this))\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const q = new RegExp(`^${NUM}\\s+`).exec(item) ?? /^(an?)\s+/.exec(item);
  const quantity = q ? toNum(q[1]) ?? 1 : 1;
  if (q) item = item.slice(q[0].length).trim();
  if (!item || /^(more|one more|it|that|this|one|same|another|another one|again|them)$/.test(item) || /^more\b/.test(item)) return undefined;
  if (/\b(allerg|address|city|deliver|budget)\b/.test(item)) return undefined;
  return { op: 'add_item', item, quantity: Math.min(quantity, 20) };
}

/** Splits "masala dosa and 2 paneer biryani, gulab jamun" into separate dish requests (only parts with real dish words). */
export function parseItems(text: string): { query: string; quantity: number }[] {
  const parts = text.split(/\s*(?:,|\band\b|\bplus\b|&|\baur\b|\balong with\b)\s*/);
  const out: { query: string; quantity: number }[] = [];
  for (const p of parts) {
    const food = phraseWords(p).filter((w) => FOOD_WORDS.has(w) && !DISH_STOP.has(w));
    if (!food.length) continue;
    const allFood = phraseWords(p).filter((w) => FOOD_WORDS.has(w));
    const q = new RegExp(`\\b${NUM}\\s+(?:plates?\\s+(?:of\\s+)?)?[a-z]`).exec(p);
    out.push({ query: [...new Set(allFood)].join(' '), quantity: q ? toNum(q[1]) ?? 1 : 1 });
  }
  return out;
}
