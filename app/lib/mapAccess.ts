// Who may use which country's map. Three levels, each including the one
// before it:
//   public  every rider
//   early   riders an admin has given early access (every new rider starts without it)
//   admin   admins only
// The rule: a new country is for admins only until Sami says otherwise. So a
// country is `admin` unless it carries `open: true` here or has been set on
// the admin page (table map_access). When the database cannot be read, the
// list below is used: that can only close a country, never open one.
import { hasDatabase, q } from './db';
import { authOn } from './session';

export type Level = 'public' | 'early' | 'admin';
export const LEVELS: Level[] = ['public', 'early', 'admin'];
const RANK: Record<Level, number> = { public: 0, early: 1, admin: 2 };

// `name` is the one in the data file names, `code` the engine's country code.
// `view`: where the map shows the whole country (longitude, latitude, zoom).
// `soon`: the country's map is still being built; it is not in the routing engine yet.
export type Country = { name: string; code: string; open?: true; soon?: true; view: [number, number, number] };
export const COUNTRIES: Country[] = [
  { name: 'estonia', code: 'EST', open: true, view: [25.5, 58.7, 6.3] },
  { name: 'latvia', code: 'LVA', open: true, view: [24.9, 56.9, 6.2] },
  { name: 'lithuania', code: 'LTU', open: true, view: [23.9, 55.3, 6.2] },
  { name: 'finland', code: 'FIN', open: true, view: [26, 64.5, 4.3] },
  { name: 'sweden', code: 'SWE', view: [16.5, 62.5, 4] },
  { name: 'norway', code: 'NOR', view: [13, 65, 3.8] },
  { name: 'denmark', code: 'DNK', view: [10.5, 56.1, 6] },
  { name: 'poland', code: 'POL', view: [19.3, 52.1, 5.3] },
  { name: 'germany', code: 'DEU', view: [10.4, 51.2, 5.1] },
  { name: 'czech-republic', code: 'CZE', view: [15.4, 49.8, 6.2] },
  { name: 'austria', code: 'AUT', view: [13.5, 47.6, 6.1] },
  { name: 'switzerland', code: 'CHE', view: [8.2, 46.8, 6.7] },
  { name: 'liechtenstein', code: 'LIE', view: [9.55, 47.16, 10] },
  { name: 'belgium', code: 'BEL', view: [4.6, 50.6, 6.6] },
  { name: 'netherlands', code: 'NLD', view: [5.3, 52.2, 6.2] },
  { name: 'luxembourg', code: 'LUX', view: [6.1, 49.8, 8.2] },
  { name: 'france', code: 'FRA', view: [2.5, 46.6, 5] },
  { name: 'spain', code: 'ESP', view: [-3.7, 40.2, 5.2] },
  { name: 'portugal', code: 'PRT', view: [-8.1, 39.6, 6] },
  { name: 'italy', code: 'ITA', view: [12.6, 42.5, 5.1] },
  { name: 'slovenia', code: 'SVN', view: [14.8, 46.1, 7.2] },
  { name: 'croatia', code: 'HRV', view: [16.4, 44.7, 6.1] },
  { name: 'bosnia-herzegovina', code: 'BIH', view: [17.8, 44.2, 6.8] },
  { name: 'montenegro', code: 'MNE', view: [19.3, 42.8, 7.8] },
  { name: 'serbia', code: 'SRB', view: [20.8, 44.0, 6.6] },
  { name: 'kosovo', code: 'XKX', view: [20.9, 42.6, 8.2] },
  { name: 'macedonia', code: 'MKD', view: [21.7, 41.6, 7.8] },
  { name: 'albania', code: 'ALB', view: [20.0, 41.1, 7.3] },
  { name: 'greece', code: 'GRC', view: [23.0, 39.0, 5.8] },
  { name: 'bulgaria', code: 'BGR', view: [25.3, 42.7, 6.5] },
  { name: 'romania', code: 'ROU', view: [25.0, 45.9, 6] },
  { name: 'moldova', code: 'MDA', view: [28.5, 47.1, 6.9] },
  { name: 'hungary', code: 'HUN', view: [19.4, 47.2, 6.5] },
  { name: 'slovakia', code: 'SVK', view: [19.6, 48.7, 6.8] },
  { name: 'ukraine', code: 'UKR', view: [31.2, 48.8, 5] },
  { name: 'turkey', code: 'TUR', view: [35.0, 39.0, 5] },
];
const fallback = (): Record<string, Level> => Object.fromEntries(COUNTRIES.map((c) => [c.name, c.open ? 'public' : 'admin']));

const KEEP_MS = 15000;
let kept: { at: number; levels: Record<string, Level> } | null = null;

// The level each country is set to.
export async function countryLevels(): Promise<Record<string, Level>> {
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.levels;
  const levels = fallback();
  if (hasDatabase()) {
    try {
      const r = await q<{ country: string; level: string }>(`SELECT country, level FROM map_access`);
      for (const row of r.rows) if (row.country in levels && LEVELS.includes(row.level as Level)) levels[row.country] = row.level as Level;
    } catch {
      // not kept: the next request asks again
      return levels;
    }
  }
  kept = { at: Date.now(), levels };
  return levels;
}

export async function setCountryLevel(country: string, level: Level, by: string): Promise<boolean> {
  if (!COUNTRIES.some((c) => c.name === country) || !LEVELS.includes(level)) return false;
  await q(
    `INSERT INTO map_access (country, level, set_by) VALUES ($1, $2, $3)
     ON CONFLICT (country) DO UPDATE SET level = EXCLUDED.level, set_by = EXCLUDED.set_by, set_at = now()`,
    [country, level, by],
  );
  kept = null;
  return true;
}

// The level of a rider. An install without sign-in is one person's own: all maps.
export const riderLevel = (user: { admin: boolean; early?: boolean }): Level => (user.admin || !authOn() ? 'admin' : user.early ? 'early' : 'public');

// The countries a rider of this level may not use.
export async function closedFor(level: Level): Promise<Country[]> {
  const levels = await countryLevels();
  return COUNTRIES.filter((c) => RANK[levels[c.name] ?? 'admin'] > RANK[level]);
}

// Whether this rider may use one country's map (and what comes with it).
export const mayUse = async (user: { admin: boolean; early?: boolean }, country: string) => !(await closedFor(riderLevel(user))).some((c) => c.name === country);

// How many riders each level reaches right now.
export async function riderCounts(): Promise<Record<Level, number>> {
  const r = await q<{ everyone: number; early: number; admins: number }>(
    `SELECT count(*)::int AS everyone,
            count(*) FILTER (WHERE u.admin)::int AS admins,
            count(*) FILTER (WHERE u.admin OR EXISTS (SELECT 1 FROM rider_levels r WHERE r.email = lower(u.email) AND r.early))::int AS early
       FROM users u`,
  );
  const x = r.rows[0];
  return { public: x?.everyone ?? 0, early: x?.early ?? 0, admin: x?.admins ?? 0 };
}
