// Weather along a route, from MET Norway's open forecast (api.met.no,
// Locationforecast 2.0; licence CC BY 4.0, credit "MET Norway").
//
// Their terms shape this file: only our server asks (never the phone), with a
// User-Agent that names the app; coordinates are rounded (here to 0.05
// degrees, about 5 km, far inside their four decimals); and an answer is kept
// until the time its Expires header gives, so the same place is not asked
// twice. Nothing about a rider goes out: only rounded points.

const URL_BASE = 'https://api.met.no/weatherapi/locationforecast/2.0/complete';
const AGENT = 'MotoNav/1.0 https://motonav.app';
const GRID = 0.05;
const MAX_KEPT = 4000;
const MIN_KEEP_MS = 30 * 60000; // never ask again sooner, whatever the header says
const AT_ONCE = 6; // requests in flight, well under their 20 a second

// One forecast step: `mm` is rain per hour over the `span` hours from `t`.
export type Hour = { t: number; span: number; mm: number | null; prob: number | null; wind: number | null; gust: number | null; temp: number | null };
type Kept = { until: number; hours: Hour[] };

const kept = new Map<string, Kept>();
const asking = new Map<string, Promise<Hour[] | null>>();
let inFlight = 0;
const waiting: (() => void)[] = [];

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const cell = (v: number) => (Math.round(v / GRID) * GRID).toFixed(2);

async function turn<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  inFlight++;
  try {
    return await fn();
  } finally {
    inFlight--;
    waiting.shift()?.();
  }
}

type Details = Record<string, unknown>;
type Step = { time?: string; data?: { instant?: { details?: Details }; next_1_hours?: { details?: Details }; next_6_hours?: { details?: Details } } };

function read(body: unknown): Hour[] {
  const series = (body as { properties?: { timeseries?: Step[] } })?.properties?.timeseries;
  if (!Array.isArray(series)) return [];
  const out: Hour[] = [];
  for (const s of series) {
    const t = Date.parse(s.time ?? '');
    if (Number.isNaN(t)) continue;
    const now = s.data?.instant?.details ?? {};
    const one = s.data?.next_1_hours?.details;
    const six = s.data?.next_6_hours?.details;
    const span = one ? 1 : 6;
    const amount = num((one ?? six)?.precipitation_amount);
    out.push({
      t,
      span,
      mm: amount == null ? null : amount / span,
      prob: num((one ?? six)?.probability_of_precipitation),
      wind: num(now.wind_speed),
      gust: num(now.wind_speed_of_gust),
      temp: num(now.air_temperature),
    });
  }
  return out;
}

async function ask(lat: string, lon: string): Promise<Hour[] | null> {
  const res = await turn(() =>
    fetch(`${URL_BASE}?lat=${lat}&lon=${lon}`, { headers: { 'User-Agent': AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(8000), cache: 'no-store' }),
  );
  if (!res.ok) return null;
  const hours = read(await res.json());
  if (!hours.length) return null;
  const expires = Date.parse(res.headers.get('expires') ?? '');
  const until = Math.max(Date.now() + MIN_KEEP_MS, Number.isNaN(expires) ? 0 : expires);
  if (kept.size >= MAX_KEPT) {
    const now = Date.now();
    for (const [k, v] of kept) if (v.until < now) kept.delete(k);
    // still full: the oldest go (a Map keeps the order things were put in)
    for (const k of kept.keys()) {
      if (kept.size < MAX_KEPT) break;
      kept.delete(k);
    }
  }
  kept.set(`${lat},${lon}`, { until, hours });
  return hours;
}

// The forecast for the 5 km cell a point lies in, or null when it cannot be had.
export async function forecast(lon: number, lat: number): Promise<Hour[] | null> {
  const la = cell(lat);
  const lo = cell(lon);
  const key = `${la},${lo}`;
  const have = kept.get(key);
  if (have && have.until > Date.now()) return have.hours;
  let p = asking.get(key);
  if (!p) {
    p = ask(la, lo)
      .catch(() => null)
      .then((h) => h ?? have?.hours ?? null) // an old answer beats none
      .finally(() => asking.delete(key));
    asking.set(key, p);
  }
  return p;
}

// The step that covers the moment `at`, or null past the end of the forecast.
export function hourAt(hours: Hour[], at: number): Hour | null {
  let found: Hour | null = null;
  for (const h of hours) {
    if (h.t > at) break;
    found = h;
  }
  return found && at - found.t < found.span * 3600000 ? found : null;
}

// --- rain that has already fallen ---
// From our own Open-Meteo server (OPEN_METEO_URL; open source, reads DWD's
// ICON-EU model from Open-Meteo's open data, CC BY 4.0). Without the setting
// there is no past rain and nothing is asked. Its first answer after new
// model data arrives can take a minute, so a slow answer is not waited for:
// it lands in the store and the next request has it.
const PAST_GRID = 0.1;
const PAST_KEEP_MS = 3 * 3600000;
const PAST_WAIT_MS = 6000;
const past = new Map<string, { at: number; mm: number | null }>();
let pastAsking: Promise<void> | null = null;
const pastCell = (v: number) => (Math.round(v / PAST_GRID) * PAST_GRID).toFixed(1);

async function askPast(cells: string[]) {
  const base = (process.env.OPEN_METEO_URL ?? '').replace(/\/$/, '');
  const lat = cells.map((c) => c.split(',')[0]).join(',');
  const lon = cells.map((c) => c.split(',')[1]).join(',');
  const res = await fetch(`${base}/v1/forecast?latitude=${lat}&longitude=${lon}&models=dwd_icon_eu&daily=precipitation_sum&past_days=7&forecast_days=1&timezone=UTC`, {
    signal: AbortSignal.timeout(180000),
    cache: 'no-store',
  });
  if (!res.ok) return;
  const body = await res.json();
  const list = (Array.isArray(body) ? body : [body]) as { daily?: { precipitation_sum?: (number | null)[] } }[];
  if (past.size > 20000) past.clear();
  cells.forEach((c, i) => {
    // the seven whole days before today; today's own total is still filling
    const days = (list[i]?.daily?.precipitation_sum ?? []).slice(0, 7).filter((v): v is number => typeof v === 'number');
    past.set(c, { at: Date.now(), mm: days.length >= 5 ? Math.round(days.reduce((a, b) => a + b, 0) * 10) / 10 : null });
  });
}

// mm of rain in the last seven days at each point; null where not known.
// `pending`: the answer is on its way, ask again in a minute.
export async function pastRain(points: [number, number][]): Promise<{ mm: (number | null)[]; pending: boolean } | null> {
  if (!process.env.OPEN_METEO_URL) return null;
  const keys = points.map(([lon, lat]) => `${pastCell(lat)},${pastCell(lon)}`);
  const fresh = (k: string) => {
    const hit = past.get(k);
    return hit && Date.now() - hit.at < PAST_KEEP_MS ? hit : null;
  };
  const need = [...new Set(keys.filter((k) => !fresh(k)))];
  if (need.length) {
    pastAsking ??= askPast(need)
      .catch(() => undefined)
      .finally(() => {
        pastAsking = null;
      });
    await Promise.race([pastAsking, new Promise((r) => setTimeout(r, PAST_WAIT_MS))]);
  }
  return { mm: keys.map((k) => fresh(k)?.mm ?? null), pending: keys.some((k) => !fresh(k)) };
}
