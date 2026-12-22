export interface LatLng {
  lat: number;
  lng: number;
}

/** Tunables (documented in README). Delivery ETA = prep_minutes + travel time. */
export const ETA_CONFIG = {
  speedKmph: Number(process.env.TWIGGY_SPEED_KMPH || 30),
  pickupBufferMin: Number(process.env.TWIGGY_PICKUP_BUFFER_MIN || 2),
  maxDeliveryKm: Number(process.env.TWIGGY_MAX_DELIVERY_KM || 40),
};

export function haversineKm(a: LatLng, b: LatLng) {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function travelMinutes(distanceKm: number) {
  return Math.ceil((distanceKm / ETA_CONFIG.speedKmph) * 60) + ETA_CONFIG.pickupBufferMin;
}

export function etaMinutes(prepMinutes: number, from: LatLng, to: LatLng) {
  const km = haversineKm(from, to);
  return { distanceKm: Math.round(km * 10) / 10, travelMin: travelMinutes(km), etaMin: prepMinutes + travelMinutes(km) };
}

/** Clock is injectable for deterministic tests/evals; never client-controllable. */
export function now(): Date {
  const fixed = process.env.TWIGGY_FIXED_NOW;
  return fixed ? new Date(fixed) : new Date();
}

export const ENFORCE_OPEN_HOURS = process.env.TWIGGY_ENFORCE_OPEN_HOURS === 'true';

function minutesOf(hhmm: string) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** "10:00-23:00" or overnight "18:00-02:00", evaluated in IST. */
export function withinHours(openHours: string, at: Date = now()) {
  const [o, c] = openHours.split('-');
  if (!o || !c) return true;
  const ist = new Date(at.getTime() + 330 * 60_000);
  const cur = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const open = minutesOf(o);
  const close = minutesOf(c);
  return open <= close ? cur >= open && cur < close : cur >= open || cur < close;
}

export function restaurantOpen(r: { is_open: boolean; open_hours: string }, at: Date = now()) {
  if (!r.is_open) return false;
  return ENFORCE_OPEN_HOURS ? withinHours(r.open_hours, at) : true;
}
