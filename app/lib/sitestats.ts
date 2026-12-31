// Our own visit statistics, the way Burohub counts a site that has no consent
// banner: nothing is kept in the visitor's browser and no outside service is
// used. The browser sends the page and where the visit came from; the server
// adds the kind of device and browser from the User-Agent and a visitor hash
// made from the day's random salt, the address and the browser. The salt is
// deleted when its day is over, so a hash cannot be traced back to an address, and
// the same person counts as a new visitor every day. The IP address and the
// full User-Agent are never stored. Rows are deleted after 14 months.
import { createHash, randomBytes } from 'node:crypto';
import { q } from './db';

export const isBot = (ua: string) => !ua || /bot|crawl|spider|slurp|headless|lighthouse|preview|monitor|curl|wget|python|node-fetch|axios|scrapy|facebookexternalhit/i.test(ua);

export function parseUA(ua: string) {
  const device = /ipad|tablet|(android(?!.*mobile))/i.test(ua) ? 'tablet' : /mobi|iphone|android/i.test(ua) ? 'phone' : 'computer';
  const browser = /edg\//i.test(ua) ? 'Edge' : /opr\/|opera/i.test(ua) ? 'Opera' : /samsungbrowser/i.test(ua) ? 'Samsung Internet' : /firefox|fxios/i.test(ua) ? 'Firefox' : /chrome|crios/i.test(ua) ? 'Chrome' : /safari/i.test(ua) ? 'Safari' : 'Other';
  const os = /android/i.test(ua) ? 'Android' : /iphone|ipad|ipod/i.test(ua) ? 'iOS' : /windows/i.test(ua) ? 'Windows' : /mac os x/i.test(ua) ? 'macOS' : /linux/i.test(ua) ? 'Linux' : 'Other';
  return { device, browser, os };
}

export type Hit = { k: 'view' | 'missing' | 'event' | 'leave'; pid: string; path: string; ref: string; utm: string; lang: string; ms: number };
const ID = /^[a-f0-9]{16,40}$/;
// Pages are counted by kind, not by their private parts: an invite link's code is not kept.
// the code in an invite or follow link is a key: it is never written to the statistics
const pagePath = (p: string) => (p.startsWith('/join/') ? '/join' : p.startsWith('/follow/') ? '/follow' : p.replace(/[^a-zA-Z0-9/_-]/g, '').slice(0, 80) || '/');

export function cleanHit(raw: unknown): Hit | null {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const k = b?.k === 'view' || b?.k === 'missing' || b?.k === 'event' || b?.k === 'leave' ? b.k : null;
  if (!k) return null;
  const pid = typeof b.pid === 'string' && ID.test(b.pid) ? b.pid : '';
  if (k !== 'event' && !pid) return null;
  let ref = '';
  try {
    ref = typeof b.r === 'string' && b.r ? new URL(b.r).hostname.replace(/^www\./, '').slice(0, 80) : '';
  } catch {
    /* not an address */
  }
  return {
    k,
    pid,
    path: k === 'event' ? String(b.p ?? '').replace(/[^a-z0-9_-]/g, '').slice(0, 30) : pagePath(String(b.p ?? '/')),
    ref,
    utm: typeof b.u === 'string' ? b.u.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 40) : '',
    lang: typeof b.l === 'string' ? b.l.slice(0, 2).toLowerCase().replace(/[^a-z]/g, '') : '',
    ms: Math.max(0, Math.min(3_600_000, Math.round(Number(b.ms) || 0))),
  };
}

let salt: { day: string; value: string } | null = null;
async function daySalt() {
  const day = new Date().toISOString().slice(0, 10);
  if (salt?.day === day) return salt.value;
  await q(`INSERT INTO stat_salts (day, salt) VALUES ($1, $2) ON CONFLICT (day) DO NOTHING`, [day, randomBytes(24).toString('hex')]);
  const value = (await q<{ salt: string }>(`SELECT salt FROM stat_salts WHERE day = $1`, [day])).rows[0].salt;
  // once a day: old salts and old rows go. Only today's salt is ever needed; one kept longer
  // would let someone with the database try addresses against yesterday's hashes.
  await q(`DELETE FROM stat_salts WHERE day < $1::date`, [day]);
  await q(`DELETE FROM site_hits WHERE at < now() - interval '14 months'`);
  salt = { day, value };
  return value;
}

export async function record(h: Hit, ip: string, ua: string, ownHost: string) {
  if (h.k === 'leave') {
    await q(`UPDATE site_hits SET ms = $2 WHERE pid = $1 AND at > now() - interval '2 hours'`, [h.pid, h.ms]);
    return;
  }
  const visitor = createHash('sha256').update(`${await daySalt()}|${ip}|${ua}`).digest('hex').slice(0, 20);
  // the visit this visitor is in: a page within the last 30 minutes, or a new one
  const last = (await q<{ session: string; source: string }>(`SELECT session, source FROM site_hits WHERE visitor = $1 AND at > now() - interval '30 minutes' ORDER BY at DESC LIMIT 1`, [visitor])).rows[0];
  const session = last?.session ?? randomBytes(8).toString('hex');
  const { device, browser, os } = parseUA(ua);
  // where the visit came from belongs to the whole visit: later pages of it keep the first page's source
  const source = h.utm || (h.ref && h.ref !== ownHost && !h.ref.endsWith(`.${ownHost}`) ? h.ref : '') || last?.source || '';
  await q(`INSERT INTO site_hits (kind, pid, visitor, session, path, source, lang, device, browser, os) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [
    h.k,
    h.pid,
    visitor,
    session,
    h.path,
    source,
    h.lang,
    device,
    browser,
    os,
  ]);
}

// --- the report on the admin screen ---
export type Count = { name: string; n: number };
export type Report = {
  days: number;
  visitors: number;
  visits: number;
  views: number;
  avgSeconds: number;
  perDay: { day: string; visitors: number; views: number }[];
  pages: Count[];
  sources: Count[];
  devices: Count[];
  browsers: Count[];
  systems: Count[];
  languages: Count[];
  events: Count[];
  missing: Count[]; // addresses that were asked for and do not exist
};

// a name and its count as Postgres gives it (count() is a bigint, so a string)
type NameRow = { name: string; n: string };
const count = (r: NameRow): Count => ({ name: r.name, n: +r.n });

export async function report(days: number): Promise<Report> {
  const since = `now() - make_interval(days => $1)`;
  const top = async (col: string, kind: string, limit = 8) =>
    (
      await q<{ name: string; n: string }>(
        `SELECT ${col} AS name, count(DISTINCT session) AS n FROM site_hits WHERE at > ${since} AND kind = '${kind}' GROUP BY 1 ORDER BY n DESC, name LIMIT ${limit}`,
        [days],
      )
    ).rows.map((r) => ({ name: r.name, n: +r.n }));
  // One query after another, not all at once: a year's report would otherwise hold most of the
  // database connections while every rider's request waits for one.
  const missing = await q<NameRow>(`SELECT path AS name, count(*) AS n FROM site_hits WHERE at > ${since} AND kind = 'missing' GROUP BY 1 ORDER BY n DESC, name LIMIT 15`, [days]);
  const tot = await q<{ visitors: string; visits: string; views: string; ms: string }>(
    `SELECT count(DISTINCT visitor) AS visitors, count(DISTINCT session) AS visits, count(*) FILTER (WHERE kind = 'view') AS views,
            coalesce(avg(ms) FILTER (WHERE kind = 'view' AND ms > 0), 0) AS ms FROM site_hits WHERE at > ${since}`,
    [days],
  );
  const perDay = await q<{ day: string; visitors: string; views: string }>(
    `SELECT to_char(d, 'YYYY-MM-DD') AS day, count(DISTINCT h.visitor) AS visitors, count(h.*) FILTER (WHERE h.kind = 'view') AS views
     FROM generate_series(current_date - ($1::int - 1), current_date, '1 day') d
     LEFT JOIN site_hits h ON h.at >= d AND h.at < d + interval '1 day' GROUP BY d ORDER BY d`,
    [days],
  );
  const pages = await q<NameRow>(`SELECT path AS name, count(*) AS n FROM site_hits WHERE at > ${since} AND kind = 'view' GROUP BY 1 ORDER BY n DESC, name LIMIT 10`, [days]);
  const sources = await top(`CASE WHEN source = '' THEN 'Direct' ELSE source END`, 'view', 10);
  const devices = await top('device', 'view');
  const browsers = await top('browser', 'view');
  const systems = await top('os', 'view');
  const languages = await top(`CASE WHEN lang = '' THEN '?' ELSE lang END`, 'view');
  const events = await q<NameRow>(`SELECT path AS name, count(*) AS n FROM site_hits WHERE at > ${since} AND kind = 'event' GROUP BY 1 ORDER BY n DESC, name LIMIT 10`, [days]);
  const t = tot.rows[0];
  return {
    days,
    visitors: +t.visitors,
    visits: +t.visits,
    views: +t.views,
    avgSeconds: Math.round(+t.ms / 1000),
    perDay: perDay.rows.map((r) => ({ day: r.day, visitors: +r.visitors, views: +r.views })),
    pages: pages.rows.map(count),
    sources,
    devices,
    browsers,
    systems,
    languages,
    events: events.rows.map(count),
    missing: missing.rows.map(count),
  };
}

// --- one day against the day before, for the vault's daily Sites report (Tallinn days) ---
export type DayTotals = { visitors: number; visits: number; views: number; avgSeconds: number; bounces: number };
export type DayReport = {
  day: string;
  now: DayTotals;
  before: DayTotals;
  pages: { name: string; views: number; seconds: number }[];
  sources: Count[];
  devices: Count[];
  events: Count[];
};

export async function dayReport(day: string): Promise<DayReport> {
  const span = (d: string) => [`(${d}::date AT TIME ZONE 'Europe/Tallinn')`, `((${d}::date + 1) AT TIME ZONE 'Europe/Tallinn')`];
  const totals = async (d: string): Promise<DayTotals> => {
    const [a, b] = span(d);
    const t = (
      await q<{ visitors: string; visits: string; views: string; ms: string; bounces: string }>(
        `WITH h AS (SELECT * FROM site_hits WHERE at >= ${a} AND at < ${b}),
              s AS (SELECT session, count(*) FILTER (WHERE kind = 'view') AS v FROM h GROUP BY session)
         SELECT (SELECT count(DISTINCT visitor) FROM h) AS visitors, (SELECT count(*) FROM s) AS visits,
                (SELECT count(*) FROM h WHERE kind = 'view') AS views,
                (SELECT coalesce(avg(ms), 0) FROM h WHERE kind = 'view' AND ms > 0) AS ms,
                (SELECT count(*) FROM s WHERE v <= 1) AS bounces`,
        [day],
      )
    ).rows[0];
    return { visitors: +t.visitors, visits: +t.visits, views: +t.views, avgSeconds: Math.round(+t.ms / 1000), bounces: +t.bounces };
  };
  const [a, b] = span('$1');
  const top = async (col: string, kind: string) =>
    (
      await q<{ name: string; n: string }>(
        `SELECT ${col} AS name, count(DISTINCT session) AS n FROM site_hits WHERE at >= ${a} AND at < ${b} AND kind = '${kind}' GROUP BY 1 ORDER BY n DESC, name LIMIT 8`,
        [day],
      )
    ).rows.map((r) => ({ name: r.name, n: +r.n }));
  // one after another, for the same reason as report()
  const now = await totals('$1');
  const before = await totals('($1::date - 1)');
  const pages = await q<{ name: string; views: string; ms: string }>(
    `SELECT path AS name, count(*) AS views, coalesce(avg(ms) FILTER (WHERE ms > 0), 0) AS ms FROM site_hits
     WHERE at >= ${a} AND at < ${b} AND kind = 'view' GROUP BY 1 ORDER BY views DESC, name LIMIT 8`,
    [day],
  );
  const sources = await top(`CASE WHEN source = '' THEN 'Direct' ELSE source END`, 'view');
  const devices = await top('device', 'view');
  const events = await q<NameRow>(`SELECT path AS name, count(*) AS n FROM site_hits WHERE at >= ${a} AND at < ${b} AND kind = 'event' GROUP BY 1 ORDER BY n DESC, name LIMIT 8`, [day]);
  return {
    day,
    now,
    before,
    pages: pages.rows.map((r) => ({ name: r.name, views: +r.views, seconds: Math.round(+r.ms / 1000) })),
    sources,
    devices,
    events: events.rows.map(count),
  };
}
