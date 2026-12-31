// What the front page says about each country: who can plan rides there and
// who gets its aerial photos. Routes follow the admin Maps page; the photo
// rules mirror the layers in components/app/useMap.ts (keep the two in step).
import { COUNTRIES, countryLevels, type Level } from './mapAccess';

export type Shown = Level | 'soon' | 'none';
export type Coverage = { name: string; routes: Shown; photos: Shown };

const NAMES: Record<string, string> = { 'czech-republic': 'Czechia', 'bosnia-herzegovina': 'Bosnia and Herzegovina', macedonia: 'North Macedonia' };
const title = (c: string) => NAMES[c] ?? c[0].toUpperCase() + c.slice(1);
// Photo layers still on trial: admins only until they are opened.
const TRIAL = new Set(['belgium', 'netherlands', 'luxembourg', 'switzerland', 'liechtenstein', 'austria', 'czech-republic', 'poland', 'france', 'italy']);

export async function coverage(): Promise<Coverage[]> {
  const levels = await countryLevels();
  return COUNTRIES.map((c) => {
    const routes: Shown = c.soon ? 'soon' : (levels[c.name] ?? 'admin');
    let photos: Shown = 'none';
    if (c.name === 'estonia' || c.name === 'spain' || c.name === 'portugal') photos = 'public';
    else if (c.name === 'denmark') photos = process.env.DATAFORDELER_API_KEY ? (levels.denmark ?? 'admin') : 'none';
    else if (c.name === 'finland') photos = process.env.NLS_API_KEY ? 'public' : process.env.NLS_WMS_USER && process.env.NLS_WMS_PASS ? 'admin' : 'none';
    else if (TRIAL.has(c.name)) photos = 'admin';
    return { name: title(c.name), routes, photos };
  });
}
