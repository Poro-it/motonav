// Address search through our own server: the outside search (Photon, by komoot)
// sees this server, never the rider's address or IP. Answers are kept for ten
// minutes, so the same search typed twice goes out once.
export type Address = { name: string; detail: string; lon: number; lat: number };

const TTL = 10 * 60 * 1000;
const MAX = 500;
const kept = new Map<string, { at: number; list: Address[] }>();
// The outside search is a free shared service: when it stops answering it is left alone for a minute.
let downUntil = 0;

export async function searchAddresses(q: string, near: [number, number] | null, limit = 5): Promise<Address[]> {
  const bias = near ? `&lat=${near[1].toFixed(2)}&lon=${near[0].toFixed(2)}` : '';
  const key = `${limit}|${q.toLowerCase()}${bias}`;
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.list;
  if (Date.now() < downUntil) return [];
  try {
    const res = await fetch(`https://photon.komoot.io/api/?limit=${limit}&q=${encodeURIComponent(q)}${bias}`, {
      headers: { 'User-Agent': 'MotoNav (https://motonav.app)' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as { features?: { properties?: Record<string, string>; geometry?: { coordinates?: [number, number] } }[] };
    const list: Address[] = [];
    for (const f of data.features ?? []) {
      const pr = f.properties ?? {};
      const c = f.geometry?.coordinates;
      if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
      const street = [pr.street, pr.housenumber].filter(Boolean).join(' ');
      list.push({
        name: pr.name ?? (street || q),
        detail: [pr.name ? street : '', pr.city, pr.county, pr.country].filter(Boolean).join(', '),
        lon: c[0],
        lat: c[1],
      });
    }
    if (kept.size >= MAX) kept.delete(kept.keys().next().value!);
    kept.set(key, { at: Date.now(), list });
    return list;
  } catch {
    downUntil = Date.now() + 60 * 1000;
    return [];
  }
}

// The address at a point the rider tapped on the map (Photon's reverse search, through this server).
// `near`: the closest address is more than 150 m away, so it is only a landmark, not this spot's address.
export type AddressAt = { name: string; detail: string; near: boolean };
const keptAt = new Map<string, { at: number; found: AddressAt | null }>();
const metres = (a: [number, number], b: [number, number]) => {
  const k = Math.cos((a[1] * Math.PI) / 180) * 111_320;
  return Math.hypot((a[0] - b[0]) * k, (a[1] - b[1]) * 110_540);
};

export async function addressAt(lon: number, lat: number): Promise<AddressAt | null> {
  const key = `${lon.toFixed(4)},${lat.toFixed(4)}`; // about 10 m: a second tap on the same spot asks nobody
  const hit = keptAt.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.found;
  if (Date.now() < downUntil) return null;
  try {
    const res = await fetch(`https://photon.komoot.io/reverse?lon=${lon.toFixed(5)}&lat=${lat.toFixed(5)}&limit=1&radius=2`, {
      headers: { 'User-Agent': 'MotoNav (https://motonav.app)' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as { features?: { properties?: Record<string, string>; geometry?: { coordinates?: [number, number] } }[] };
    const f = data.features?.[0];
    const pr = f?.properties ?? {};
    const c = f?.geometry?.coordinates;
    let found: AddressAt | null = null;
    if (f && c) {
      const street = [pr.street, pr.housenumber].filter(Boolean).join(' ');
      const name = street || pr.name || pr.city || '';
      const place = pr.city ?? pr.district ?? pr.county ?? '';
      if (name)
        found = {
          name,
          detail: [street && pr.name ? pr.name : '', place !== name ? place : '', pr.country].filter(Boolean).join(', '),
          near: metres([lon, lat], c) > 150,
        };
    }
    if (keptAt.size >= MAX) keptAt.delete(keptAt.keys().next().value!);
    keptAt.set(key, { at: Date.now(), found });
    return found;
  } catch {
    downUntil = Date.now() + 60 * 1000;
    return null;
  }
}
