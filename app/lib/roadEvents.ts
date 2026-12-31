// Road works, closures, accidents and hazards on the road, from the countries'
// own road authorities. Official open feeds only, no key, no paid provider
// (vault: Projects/MotoNav/roadworks-sources.md). Each source is read into one
// plain shape, kept in memory and read again every few minutes.
//
// On trial: admins only (app/api/roadevents). Four of the licences are not
// confirmed yet (Lithuania, Germany, Flanders, Brussels) and must be before
// riders see those.
import { gunzipSync } from 'node:zlib';
import type { LonLat } from './nav';

import type { EventKind, RoadEventLike } from './roadEventsOn';

// `blocks`: the whole road is shut, so a plan goes round it. A closed lane, ramp or carriageway does not block.
export type RoadEvent = RoadEventLike;
export type { EventKind };

type Source = {
  country: string;
  name: string; // shown as the source of the data
  credit: string; // the attribution line the licence asks for
  everyMin: number;
  read: () => Promise<RoadEvent[]>;
};

const UA = 'MotoNav road events (motonav.app)';
const SOON_MS = 2 * 86400_000; // works that start within two days are shown already
const MAX_LINE = 80;

async function get(url: string, headers: Record<string, string> = {}, ms = 25000): Promise<Response> {
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip', ...headers }, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  return res;
}
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const okPoint = (p: LonLat) => Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90 && !(p[0] === 0 && p[1] === 0);
const iso = (v: unknown): string | null => {
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v.includes('T') ? v : v.replace(' ', 'T'));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
// a long line is thinned: the map needs its shape, not every metre
function thin(line: LonLat[]): LonLat[] | undefined {
  const good = line.filter(okPoint);
  if (good.length < 2) return undefined;
  if (good.length <= MAX_LINE) return good;
  const step = (good.length - 1) / (MAX_LINE - 1);
  return Array.from({ length: MAX_LINE }, (_, n) => good[Math.round(n * step)]);
}
const middle = (line: LonLat[]) => line[Math.floor(line.length / 2)];
// over already, or too far ahead to matter today
function current(e: RoadEvent, now: number): boolean {
  if (e.to && Date.parse(e.to) < now) return false;
  if (e.from && Date.parse(e.from) > now + SOON_MS) return false;
  return okPoint(e.point);
}

// ---- Finland: Fintraffic Digitraffic (GeoJSON) ----
async function finland(): Promise<RoadEvent[]> {
  const out: RoadEvent[] = [];
  for (const part of ['roadworks', 'traffic-announcements']) {
    const d = await (await get(`https://tie.digitraffic.fi/api/traffic-message/v2/${part}`, { 'Digitraffic-User': 'MotoNav' })).json();
    for (const f of d?.features ?? []) {
      const g = f?.geometry;
      const a = f?.properties?.announcements?.[0];
      if (!g || !a) continue;
      const lines: LonLat[][] = g.type === 'Point' ? [[g.coordinates]] : g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      const line = lines.flat().map((c: number[]) => [c[0], c[1]] as LonLat);
      if (!line.length) continue;
      const feats: string[] = (a.features ?? []).map((x: any) => clean(x?.name, 60) + (x?.quantity != null ? ` ${x.quantity} ${clean(x.unit, 8)}` : '')).filter(Boolean);
      const type = String(f.properties.trafficAnnouncementType ?? '');
      const closed = feats.some((x) => /suljettu liikenteeltä/i.test(x) && /^tie /i.test(x)) || /tie suljettu/i.test(feats.join(' '));
      out.push({
        id: `fi:${f.properties.situationId}`,
        country: 'FI',
        ...(closed ? { blocks: true as const } : {}),
        kind: closed ? 'closed' : f.properties.situationType === 'road work' ? 'works' : /accident/.test(type) ? 'accident' : 'hazard',
        title: clean(a.title, 140),
        detail: [clean(a.location?.description, 260), feats.join(', ')].filter(Boolean).join(' · ').slice(0, 400),
        from: iso(a.timeAndDuration?.startTime),
        to: iso(a.timeAndDuration?.endTime),
        point: line.length > 1 ? middle(line) : line[0],
        line: thin(line),
      });
    }
  }
  return out;
}

// ---- Lithuania: Via Lietuva (JSON, "lat lon lat lon" lines) ----
async function lithuania(): Promise<RoadEvent[]> {
  const d = await (await get('https://restrictions.eismoinfo.lt/')).json();
  const out: RoadEvent[] = [];
  for (const x of Array.isArray(d) ? d : []) {
    const nums = String(x?.location?.polyline ?? '')
      .trim()
      .split(/\s+/)
      .map(Number);
    const line: LonLat[] = [];
    for (let n = 0; n + 1 < nums.length; n += 2) line.push([nums[n + 1], nums[n]]);
    if (!line.length) continue;
    const limits = (x.restrictions ?? []).map((r: any) => `${clean(r?.restrictionType, 30)} ${r?.value ?? ''}`.trim()).filter(Boolean);
    out.push({
      id: `lt:${x._id}`,
      country: 'LT',
      kind: x.type === 'CONSTRUCTION' ? 'works' : 'hazard',
      title: clean(x.shortDescription, 100) || clean(x.location?.street, 100),
      detail: [clean(x.description, 240), clean(x.location?.street, 120), limits.join(', ')].filter(Boolean).join(' · ').slice(0, 400),
      from: iso(x.startTime),
      to: iso(x.endTime),
      point: middle(line),
      line: thin(line),
    });
  }
  return out;
}

// ---- Germany: Autobahn GmbH (JSON, one question per motorway) ----
// `services`: road works and closures change slowly; warnings (queues, slow traffic) by the minute,
// so the two are read on their own clocks.
async function germany(services: ('roadworks' | 'closure' | 'warning')[]): Promise<RoadEvent[]> {
  const base = 'https://verkehr.autobahn.de/o/autobahn';
  const roads: string[] = ((await (await get(`${base}/`)).json())?.roads ?? []).filter((r: unknown) => typeof r === 'string' && /^A\d+/.test(r as string));
  const jobs = roads.flatMap((r) => services.map((s) => ({ r, s })));
  const out: RoadEvent[] = [];
  const worker = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      try {
        const d = await (await get(`${base}/${encodeURIComponent(j.r)}/services/${j.s}`, {}, 15000)).json();
        for (const x of d?.[j.s] ?? []) {
          const lat = Number(x?.coordinate?.lat);
          const lon = Number(x?.coordinate?.long);
          const ext = String(x?.extent ?? '')
            .split(',')
            .map(Number);
          const from = iso(x.startTimestamp);
          // "future" with no date is a plan, not something on the road today
          if (x.future === true && !from) continue;
          out.push({
            id: `de:${clean(x.identifier, 120)}`,
            country: 'DE',
            // a warning is a queue or slow traffic when it says so; anything else it warns of is a hazard
            kind: j.s === 'warning' ? (x.abnormalTrafficType ? 'jam' : 'hazard') : j.s === 'closure' || x.isBlocked === 'true' ? 'closed' : 'works',
            ...(x.isBlocked === 'true' ? { blocks: true as const } : {}),
            title: [clean(x.title, 100), clean(x.subtitle, 80)].filter(Boolean).join(', '),
            detail: ((j.s === 'warning' && x.averageSpeed ? `${clean(String(x.averageSpeed), 4)} km/h${x.delayTimeValue ? `, +${clean(String(x.delayTimeValue), 4)} min` : ''}. ` : '') + (Array.isArray(x.description) ? x.description.map((l: unknown) => clean(l, 200)).filter(Boolean).join(' ') : '')).slice(0, 400),
            from,
            to: null,
            point: [lon, lat],
            line: ext.length === 4 ? thin([[ext[1], ext[0]], [ext[3], ext[2]]]) : undefined,
          });
        }
      } catch {
        /* one motorway did not answer: the others still count */
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  if (roads.length && !out.length) throw new Error('no motorway answered');
  return out;
}

// ---- Brussels: Brussels Mobility (GeoJSON points) ----
async function brussels(): Promise<RoadEvent[]> {
  const d = await (await get('https://data.mobility.brussels/mobiris/events/?events=all')).json();
  const out: RoadEvent[] = [];
  for (const f of d?.features ?? []) {
    const c = f?.geometry?.coordinates;
    const p = f?.properties ?? {};
    if (!Array.isArray(c)) continue;
    const code = String(p.datex_codes ?? '');
    out.push({
      id: `be-bru:${clean(f.id, 80)}`,
      country: 'BE',
      kind: code === 'ACC' ? 'accident' : code === 'RWK' ? 'works' : 'hazard',
      title: [clean(p.type_fr, 40), clean(p.location_fr, 80)].filter(Boolean).join(', '),
      detail: [clean(p.consequences_fr, 200), clean(p.location_nl, 80)].filter(Boolean).join(' · '),
      from: iso(p.start_time),
      to: iso(p.end_time),
      point: [c[0], c[1]],
    });
  }
  return out;
}

// ---- DATEX II, versions 2 and 3: the Netherlands, Luxembourg, Flanders, France ----
// Read with patterns, not an XML library: the four feeds use different prefixes
// and versions, and all we need from a record is its type, place, times and text.
const tag = (xml: string, name: string) => new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([^<]*)<`).exec(xml)?.[1]?.trim() ?? '';
const unxml = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");

// Belgian Lambert 72 (the grid Flanders publishes in) to longitude and latitude, good to a few metres.
function fromLambert72(x: number, y: number): LonLat {
  const n = 0.77164219;
  const F = 1.81329763;
  const thetaFudge = 0.00014204;
  const e = 0.08199189;
  const a = 6378388;
  const xReal = 149910 - x;
  const yReal = 5400150 - y;
  const rho = Math.sqrt(xReal * xReal + yReal * yReal);
  const theta = Math.atan(xReal / -yReal);
  const lon = ((0.07604294 + (theta + thetaFudge) / n) * 180) / Math.PI;
  let lat = 0;
  for (let i = 0; i < 6; i++) lat = 2 * Math.atan(Math.pow((F * a) / rho, 1 / n) * Math.pow((1 + e * Math.sin(lat)) / (1 - e * Math.sin(lat)), e / 2)) - Math.PI / 2;
  return [lon, (lat * 180) / Math.PI];
}

const DATEX_KIND: Record<string, EventKind> = {
  MaintenanceWorks: 'works',
  ConstructionWorks: 'works',
  Accident: 'accident',
  VehicleObstruction: 'hazard',
  GeneralObstruction: 'hazard',
  EnvironmentalObstruction: 'hazard',
  InfrastructureDamageObstruction: 'hazard',
  AnimalPresenceObstruction: 'hazard',
  WeatherRelatedRoadConditions: 'hazard',
  NonWeatherRelatedRoadConditions: 'hazard',
  PoorEnvironmentConditions: 'hazard',
  AbnormalTraffic: 'jam',
};
// lane and carriageway management: only what closes or narrows the road
const CLOSES = /^(roadClosed|carriagewayClosures|closedPermanentlyForTheWinter|intermittentShortTermClosures)$/;
const NARROWS = /^(laneClosures|narrowLanes|newRoadworksLayout|contraflow|singleAlternateLineTraffic|lanesDeviated|hardShoulderRunning)$/;

function datex(xml: string, country: string, idPrefix: string): RoadEvent[] {
  const out: RoadEvent[] = [];
  const seen = new Set<string>();
  const re = /<(?:\w+:)?situationRecord\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?situationRecord>/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const type = /xsi:type="(?:\w+:)?(\w+)"/.exec(m[1])?.[1] ?? '';
    const id = /\bid="([^"]+)"/.exec(m[1])?.[1] ?? '';
    const body = m[2];
    const manage = tag(body, 'roadOrCarriagewayOrLaneManagementType');
    const kind: EventKind | undefined = DATEX_KIND[type] ?? (type === 'RoadOrCarriagewayOrLaneManagement' ? (CLOSES.test(manage) ? 'closed' : NARROWS.test(manage) ? 'works' : undefined) : undefined);
    if (!kind || !id) continue;

    let line: LonLat[] = [];
    const pos = /<(?:\w+:)?gmlLineString([^>]*)>\s*<(?:\w+:)?posList[^>]*>([^<]+)</.exec(body) ?? /<(?:\w+:)?posList()[^>]*>([^<]+)</.exec(body);
    if (pos) {
      const nums = pos[2].trim().split(/\s+/).map(Number);
      const grid = /31370/.test(pos[1]);
      for (let n = 0; n + 1 < nums.length; n += 2) line.push(grid ? fromLambert72(nums[n], nums[n + 1]) : [nums[n + 1], nums[n]]);
    }
    if (!line.length) {
      const pts = /<(?:\w+:)?latitude>([^<]+)<\/(?:\w+:)?latitude>\s*<(?:\w+:)?longitude>([^<]+)</g;
      for (let p = pts.exec(body); p && line.length < 2; p = pts.exec(body)) line.push([Number(p[2]), Number(p[1])]);
    }
    line = line.filter(okPoint);
    if (!line.length) continue;

    const road =
      tag(body, 'roadName') ||
      tag(body, 'roadNumber') ||
      /<(?:\w+:)?value[^>]*>([^<]+)<\/(?:\w+:)?value>\s*<\/(?:\w+:)?values>\s*<\/(?:\w+:)?descriptor>\s*<(?:\w+:)?tpegOtherPointDescriptorType>linkName/.exec(body)?.[1] ||
      '';
    const town = /<(?:\w+:)?value[^>]*>([^<]+)<\/(?:\w+:)?value>\s*<\/(?:\w+:)?values>\s*<\/(?:\w+:)?descriptor>\s*<(?:\w+:)?tpegOtherPointDescriptorType>townName/.exec(body)?.[1] ?? '';
    const comments = [...body.matchAll(/<(?:\w+:)?comment>\s*<(?:\w+:)?values>\s*<(?:\w+:)?value[^>]*>([^<]+)</g)].map((c) => unxml(c[1]).trim());
    const what = tag(body, 'roadMaintenanceType') || tag(body, 'constructionWorkType') || tag(body, 'accidentType') || tag(body, 'obstructionType') || tag(body, 'vehicleObstructionType') || manage || tag(body, 'weatherRelatedRoadConditionType');
    const point = line.length > 1 ? middle(line) : line[0];
    // one works site is often several records at one spot (the works, the lane rule, the speed rule): one mark for it
    const spot = `${kind}:${point[0].toFixed(4)},${point[1].toFixed(4)}`;
    if (seen.has(spot)) continue;
    seen.add(spot);
    out.push({
      id: `${idPrefix}:${id.slice(0, 100)}`,
      country,
      kind,
      ...(manage === 'roadClosed' ? { blocks: true as const } : {}),
      title: [clean(unxml(road), 60), clean(unxml(town), 60)].filter(Boolean).join(', ') || clean(what, 60),
      detail: [clean(what, 60), ...comments.slice(0, 3).map((c) => clean(c, 160))].filter(Boolean).join(' · ').slice(0, 400),
      from: iso(tag(body, 'overallStartTime')),
      to: iso(tag(body, 'overallEndTime')),
      point,
      line: line.length > 1 ? thin(line) : undefined,
    });
  }
  return out;
}

async function netherlands(): Promise<RoadEvent[]> {
  const res = await get('https://opendata.ndw.nu/actueel_beeld.xml.gz', {}, 40000);
  const raw = Buffer.from(await res.arrayBuffer());
  // the file is gzip whether or not the server also said so in its headers
  const xml = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  return datex(xml, 'NL', 'nl');
}
const luxembourg = async () => datex(await (await get('https://cita.lu/info_trafic/datex/situationrecord36')).text(), 'LU', 'lu');
const flanders = async () => datex(await (await get('https://www.verkeerscentrum.be/uitwisseling/datex2v3full', {}, 40000)).text(), 'BE', 'be-vl');
const france = async () =>
  datex(await (await get('https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/Evenementiel-DIR/grt/RRN/content.xml', {}, 40000)).text(), 'FR', 'fr');

export const SOURCES: Source[] = [
  { country: 'FI', name: 'Fintraffic', credit: 'Source: Fintraffic / digitraffic.fi, licence CC 4.0 BY', everyMin: 5, read: finland },
  { country: 'LT', name: 'Via Lietuva', credit: 'AB "Via Lietuva", eismoinfo.lt', everyMin: 10, read: lithuania },
  { country: 'DE', name: 'Autobahn GmbH', credit: 'Die Autobahn GmbH des Bundes (motorways only)', everyMin: 20, read: () => germany(['roadworks', 'closure']) },
  // Queues and slow traffic on the motorways: where there is no speed limit, a queue ahead is the thing to know.
  // Part of this feed comes to the Autobahn GmbH from a commercial supplier: admins only until its terms are read.
  { country: 'DE', name: 'Autobahn GmbH, traffic', credit: 'Die Autobahn GmbH des Bundes (motorways only)', everyMin: 3, read: () => germany(['warning']) },
  { country: 'NL', name: 'NDW', credit: 'NDW, Nationaal Dataportaal Wegverkeer (CC0)', everyMin: 5, read: netherlands },
  { country: 'LU', name: 'CITA', credit: 'Administration des ponts et chaussées, CITA (CC0)', everyMin: 5, read: luxembourg },
  { country: 'BE', name: 'Verkeerscentrum', credit: 'Vlaams Verkeerscentrum', everyMin: 10, read: flanders },
  { country: 'BE', name: 'Brussels Mobility', credit: 'Brussels Mobility', everyMin: 10, read: brussels },
  { country: 'FR', name: 'Bison Futé', credit: 'Bison Futé / DIR, Licence Ouverte 2.0 (national roads without toll)', everyMin: 10, read: france },
];

// ---- the copy in memory ----
type Kept = { events: RoadEvent[]; readAt: number; triedAt: number; busy: Promise<void> | null; error: string };
// one per source, by position; made anew when the list of sources has changed (a new build in a running process)
const store = globalThis as unknown as { mnRoadEvents?: Kept[] };
if (store.mnRoadEvents?.length !== SOURCES.length) store.mnRoadEvents = SOURCES.map(() => ({ events: [], readAt: 0, triedAt: 0, busy: null, error: '' }));
const kept = store.mnRoadEvents;

function refresh(n: number): Promise<void> {
  const k = kept[n];
  if (k.busy) return k.busy;
  k.triedAt = Date.now();
  k.busy = SOURCES[n]
    .read()
    .then((events) => {
      const now = Date.now();
      k.events = events.filter((e) => current(e, now));
      k.readAt = now;
      k.error = '';
    })
    .catch((e) => {
      k.error = e instanceof Error ? e.message : 'failed';
      console.error('road events:', SOURCES[n].name, k.error);
      // a source that has been silent for two hours is not shown as if it were current
      if (Date.now() - k.readAt > 2 * 3600_000) k.events = [];
    })
    .finally(() => {
      k.busy = null;
    });
  return k.busy;
}

// What is on the roads inside the box [west, south, east, north]. Sources that are due are read
// again; the first question after a start waits for them (a few seconds), later ones get the copy.
export async function roadEvents(box: [number, number, number, number], max = 1500): Promise<{ events: RoadEvent[]; sources: { country: string; name: string; credit: string; n: number; readAt: number; error: string }[] }> {
  const now = Date.now();
  const due = SOURCES.map((s, n) => ({ s, n })).filter(({ s, n }) => now - Math.max(kept[n].readAt, kept[n].triedAt) > s.everyMin * 60_000);
  const first = due.filter(({ n }) => !kept[n].readAt).map(({ n }) => refresh(n));
  for (const { n } of due) void refresh(n);
  if (first.length) await Promise.race([Promise.allSettled(first), new Promise((r) => setTimeout(r, 12000))]);
  const [w, s, e, n] = box;
  const inBox = (p: LonLat) => p[0] >= w && p[0] <= e && p[1] >= s && p[1] <= n;
  const rank: Record<EventKind, number> = { closed: 0, accident: 1, jam: 2, hazard: 3, works: 4 };
  const t = Date.now();
  const events = kept
    .flatMap((k) => k.events)
    .filter((ev) => current(ev, t) && (inBox(ev.point) || ev.line?.some(inBox)))
    .sort((a, b) => rank[a.kind] - rank[b.kind])
    .slice(0, max);
  return { events, sources: SOURCES.map((src, i) => ({ country: src.country, name: src.name, credit: src.credit, n: kept[i].events.length, readAt: kept[i].readAt, error: kept[i].error })) };
}
