// Photos of a spot on the map, for the tapped-point menu: the nearest freely
// licensed photos on Wikimedia Commons within 500 m. The server asks Commons
// and passes the pictures on (app/api/photo), so the rider's browser never
// tells Wikimedia where the rider is looking. The licences ask for a credit:
// author, licence and a link to the file's page go with every photo.

const API = 'https://commons.wikimedia.org/w/api.php';
const UA = 'MotoNav/1.0 (https://motonav.app)';
const RADIUS_M = 500;
const KEEP = 3;
const NAMED_M = 300; // a named place: its photos may be taken from across the square
const NEAR_NAMED_M = 150; // and the fill-up stays close, so it shows the place, not the town
const DAY = 86_400_000;
// Commons thumbnails, from either of its picture hosts; nothing else is passed on.
export const THUMB_HOSTS = ['https://upload.wikimedia.org/wikipedia/commons/thumb/', 'https://thumb.wikimedia.org/wikipedia/commons/thumb/'];
// The address is parsed first, so `%2e%2e` and the like are judged as the server would read them.
export const isThumb = (u: string) => {
  try {
    const url = new URL(u);
    if (url.username || url.password || url.search || url.hash || url.href !== u) return false;
    const path = decodeURIComponent(url.pathname);
    if (/\.\.|[\s\\]|%/.test(path)) return false;
    return THUMB_HOSTS.some((h) => url.href.startsWith(h)) && /\.(jpe?g|png|webp)$/i.test(path);
  } catch {
    return false;
  }
};

export type PlacePhoto = { title: string; thumb: string; w: number; h: number; by: string; lic: string; page: string; m: number };

type Kept = { at: number; photos: PlacePhoto[] };
const g = globalThis as unknown as { __motonavPlacePhotos?: Map<string, Kept> };
const cache = (g.__motonavPlacePhotos ??= new Map());

const FREE = /^(cc0|cc[ -]by(-sa)?([ -]\d\.\d)?|public domain|pd|attribution|gfdl)/i;
const text = (html: string | undefined) =>
  (html ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

async function ask(params: Record<string, string>): Promise<any> {
  const url = `${API}?${new URLSearchParams({ format: 'json', formatversion: '2', ...params })}`;
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`commons ${res.status}`);
  const data = await res.json();
  // Commons answers its errors ("search is too busy") with status 200
  if (data?.error) throw new Error(`commons ${data.error.code ?? 'error'}`);
  return data;
}

// What Commons knows about a set of files: the free, large-enough JPEGs, each
// with its credit and its distance from the spot (from the file's own position).
async function describe(pageids: number[], lon: number, lat: number): Promise<PlacePhoto[]> {
  if (!pageids.length) return [];
  const info = await ask({
    action: 'query',
    pageids: pageids.join('|'),
    prop: 'imageinfo|coordinates',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '640',
    iiextmetadatafilter: 'LicenseShortName|Artist',
  });
  const out: PlacePhoto[] = [];
  for (const page of info?.query?.pages ?? []) {
    const ii = page?.imageinfo?.[0];
    const thumb = String(ii?.thumburl ?? '').split('?')[0]; // without its tracking query
    if (!ii || ii.mime !== 'image/jpeg' || !isThumb(thumb)) continue;
    if (ii.width < 800 || ii.height < 500) continue; // small scans, icons, crops
    const lic = text(ii.extmetadata?.LicenseShortName?.value);
    if (!FREE.test(lic)) continue;
    const c = page?.coordinates?.[0];
    out.push({
      title: String(page.title ?? '').replace(/^File:/, '').replace(/\.jpe?g$/i, '').slice(0, 100),
      thumb,
      w: ii.thumbwidth,
      h: ii.thumbheight,
      by: text(ii.extmetadata?.Artist?.value),
      lic,
      page: ii.descriptionurl,
      m: c ? Math.round(metres(lon, lat, c.lon, c.lat)) : 0,
    });
  }
  return out;
}

const metres = (lon1: number, lat1: number, lon2: number, lat2: number) => {
  const k = Math.PI / 180;
  const x = (lon2 - lon1) * k * Math.cos(((lat1 + lat2) / 2) * k);
  return Math.hypot(x, (lat2 - lat1) * k) * 6_371_000;
};

// `name` is the place's own name from the map (a sight, a cafe): photos whose
// file name or description has it, within NAMED_M, come first. Only the name
// and the spot go to Commons, from the server, as with the plain spot search.
export async function placePhotos(lon: number, lat: number, name = ''): Promise<PlacePhoto[]> {
  const named = name.replace(/["\\:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  // about 100 m: taps close together share an answer
  const key = `${lat.toFixed(3)},${lon.toFixed(3)},${named.toLowerCase()}`;
  const kept = cache.get(key);
  if (kept && Date.now() - kept.at < (kept.photos.length ? 7 * DAY : DAY)) return kept.photos;

  let photos: PlacePhoto[] = [];
  if (named.length >= 3) {
    // a failed name search still leaves the nearest photos
    const hits = await ask({ action: 'query', list: 'search', srsearch: `"${named}" nearcoord:${NAMED_M}m,${lat},${lon}`, srnamespace: '6', srlimit: '12' }).catch(() => null);
    const ids: number[] = (hits?.query?.search ?? []).map((h: { pageid: number }) => h.pageid);
    photos = (await describe(ids, lon, lat).catch(() => [])).sort((a, b) => a.m - b.m).slice(0, KEEP);
  }
  if (photos.length < KEEP) {
    const near = await ask({ action: 'query', list: 'geosearch', gscoord: `${lat}|${lon}`, gsradius: String(named ? NEAR_NAMED_M : RADIUS_M), gsnamespace: '6', gslimit: '30' });
    const found: { pageid: number }[] = near?.query?.geosearch ?? [];
    const have = new Set(photos.map((p) => p.page));
    const more = (await describe(found.map((f) => f.pageid), lon, lat)).filter((p) => !have.has(p.page)).sort((a, b) => a.m - b.m);
    photos = [...photos, ...more].slice(0, KEEP);
  }
  if (cache.size > 5000) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), photos });
  return photos;
}
