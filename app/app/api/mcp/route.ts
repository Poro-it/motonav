// MCP server (Streamable HTTP, JSON responses, no session state) so an AI
// assistant can plan routes with the rider: plan, look at what is along the
// way, search the web for the area, then save the result into the app.
//
// Local use only for now: there is no sign-in, so requests from web pages on
// other origins are refused.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextResponse } from 'next/server';
import { newId, trimCoords, type SavedRoute } from '@/lib/favorites';
import { toGpx } from '@/lib/gpx';
import { planRoute, type PlannedRoute } from '@/lib/plan';
import { nearestPlace, searchPlaces } from '@/lib/places';
import { poisNear } from '@/lib/pois';
import { rider } from '@/lib/session';
import { deleteFavorite, getRoute, listFavorites, savePlace, saveRoute } from '@/lib/store';

type LonLat = [number, number];
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const KINDS = ['fuel', 'fire', 'laavu', 'hut', 'view', 'tower', 'waterfall', 'sight', 'cafe', 'camera'];

// Routes planned in this server's lifetime, so later calls can refer to them.
type Planned = { route: PlannedRoute; request: any; label: string };
const g = globalThis as unknown as { __motonavPlanned?: Map<string, Planned> };
const planned = (g.__motonavPlanned ??= new Map());
function remember(p: Planned) {
  const id = newId();
  planned.set(id, p);
  if (planned.size > 40) planned.delete(planned.keys().next().value!);
  return id;
}

const point = { type: 'object', properties: { lat: { type: 'number' }, lon: { type: 'number' } }, required: ['lat', 'lon'] };
const toLonLat = (p: any): LonLat | null =>
  p && typeof p.lat === 'number' && typeof p.lon === 'number' && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180 ? [p.lon, p.lat] : null;

const TOOLS = [
  {
    name: 'find_place',
    description: 'Look up a town, address or named place and get its coordinates. Use before plan_route when you only have a name.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, near: { ...point, description: 'Prefer results near this point' } },
      required: ['query'],
    },
  },
  {
    name: 'plan_route',
    description:
      'Plan a motorcycle route on the loaded map (Finland, Estonia, Latvia and Lithuania). round_trip needs hours or km, or a list of via points to loop through; a_to_b needs end. curvy 0-1000 sets how strongly small numbered back roads are preferred over fast roads (default 700). Returns a route_id for the other tools, distance, time, road numbers used, the fuel plan for the bike and how many stops of each kind lie along it.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['a_to_b', 'round_trip'] },
        start: point,
        end: point,
        via: { type: 'array', items: point, description: 'Places to pass in order, at most 20' },
        hours: { type: 'number', description: 'round_trip without via: riding time' },
        km: { type: 'number', description: 'round_trip without via: distance' },
        curvy: { type: 'number', minimum: 0, maximum: 1000 },
        gravel: { type: 'boolean', description: 'Allow gravel roads (default false)' },
        alternative: { type: 'integer', description: 'round_trip: 0 is the best loop, 1 and 2 the next best, 3+ other directions' },
        bike_range_km: { type: 'number', description: 'Range on a full tank (default 600, a BMW R 1250 GS Adventure)' },
        reserve_pct: { type: 'number', description: 'Share of the tank never planned for (default 20)' },
      },
      required: ['mode', 'start'],
    },
  },
  {
    name: 'stops_along',
    description: `Places along a planned route, in riding order. kinds: ${KINDS.join(', ')} (laavu = lean-to shelter, fire = fireplace or grill spot, sight = attraction with a Wikipedia entry).`,
    inputSchema: {
      type: 'object',
      properties: {
        route_id: { type: 'string' },
        kinds: { type: 'array', items: { type: 'string', enum: KINDS } },
        limit: { type: 'integer', description: 'Default 40, at most 200' },
      },
      required: ['route_id'],
    },
  },
  {
    name: 'route_outline',
    description:
      'Named places along a planned route, about evenly spaced, with the kilometre mark of each. Use these names for web searches about the area (road conditions, events, places to eat or sleep).',
    inputSchema: {
      type: 'object',
      properties: { route_id: { type: 'string' }, points: { type: 'integer', description: 'How many, 2-12 (default 8)' } },
      required: ['route_id'],
    },
  },
  {
    name: 'places_near',
    description: 'Fuel, fireplaces, shelters, viewpoints, sights, cafes or speed cameras near a point, nearest first.',
    inputSchema: {
      type: 'object',
      properties: {
        lat: { type: 'number' },
        lon: { type: 'number' },
        radius_km: { type: 'number', description: 'Default 10, at most 50' },
        kinds: { type: 'array', items: { type: 'string', enum: KINDS } },
        limit: { type: 'integer', description: 'Default 30, at most 100' },
      },
      required: ['lat', 'lon'],
    },
  },
  {
    name: 'save_route',
    description: "Save a planned route to the rider's favourites. It then appears under Saved in the app, ready to open and ride.",
    inputSchema: { type: 'object', properties: { route_id: { type: 'string' }, name: { type: 'string' } }, required: ['route_id', 'name'] },
  },
  {
    name: 'save_place',
    description: "Save a place to the rider's favourites.",
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' }, note: { type: 'string' } },
      required: ['name', 'lat', 'lon'],
    },
  },
  { name: 'list_saved', description: "The rider's saved routes and places.", inputSchema: { type: 'object', properties: {} } },
  {
    name: 'delete_saved',
    description: 'Delete a saved route or place. Ask the rider first.',
    inputSchema: {
      type: 'object',
      properties: { type: { type: 'string', enum: ['route', 'place'] }, id: { type: 'string' } },
      required: ['type', 'id'],
    },
  },
  {
    name: 'export_gpx',
    description: 'Write a planned or saved route to a GPX file (track plus a 50-point route for BMW Motorrad Connected) and return the file path.',
    inputSchema: {
      type: 'object',
      properties: { route_id: { type: 'string' }, saved_route_id: { type: 'string' }, name: { type: 'string' } },
    },
  },
];

class ToolError extends Error {}
const fail = (m: string): never => {
  throw new ToolError(m);
};
const need = (id: unknown): Planned =>
  (typeof id === 'string' && planned.get(id)) || fail('Unknown route_id. Routes are kept only while the app server runs; plan it again.');

// The outside search is a free shared service. When it stops answering it
// is left alone for five minutes, so one outage does not slow every call.
let photonDownUntil = 0;
async function photon(path: string) {
  if (Date.now() < photonDownUntil) fail('The address search service is not answering');
  try {
    const res = await fetch(`https://photon.komoot.io/${path}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error();
    return (await res.json()).features ?? [];
  } catch {
    photonDownUntil = Date.now() + 5 * 60 * 1000;
    return fail('The address search service is not answering');
  }
}
const placeName = (pr: any) =>
  [pr.name ?? [pr.street, pr.housenumber].filter(Boolean).join(' '), pr.city, pr.county, pr.country].filter(Boolean).join(', ');

async function call(name: string, a: any): Promise<unknown> {
  switch (name) {
    case 'find_place': {
      const q = typeof a.query === 'string' ? a.query.trim().slice(0, 120) : '';
      if (q.length < 2) fail('query is too short');
      const near = toLonLat(a.near);
      const bias = near ? `&lat=${near[1].toFixed(2)}&lon=${near[0].toFixed(2)}` : '';
      // Towns and villages come from our own map data. The outside search
      // adds addresses and other named places, when it answers.
      const local = searchPlaces(q, near, 4);
      const found = await photon(`api/?limit=6&q=${encodeURIComponent(q)}${bias}`).catch(() => []);
      const remote = found.map((f: any) => ({ name: placeName(f.properties), lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] }));
      if (!local.length && !remote.length) fail('Nothing found. Only towns and villages can be found while the address search is not answering.');
      return [...local, ...remote];
    }

    case 'plan_route': {
      const start = toLonLat(a.start) ?? fail('start needs lat and lon');
      const curvy = typeof a.curvy === 'number' ? Math.min(1000, Math.max(0, a.curvy)) : 700;
      const request = {
        mode: a.mode === 'round_trip' ? 'round' : 'ab',
        start,
        end: toLonLat(a.end) ?? undefined,
        via: Array.isArray(a.via) ? a.via.map(toLonLat).filter(Boolean) : [],
        weights: { fast: 1000 - curvy, curvy, scenery: 0, sights: 0 },
        gravel: a.gravel === true,
        target: typeof a.hours === 'number' ? { hours: a.hours } : typeof a.km === 'number' ? { km: a.km } : undefined,
        seed: Number.isInteger(a.alternative) ? a.alternative : 0,
        bike: { rangeKm: a.bike_range_km ?? 600, reservePct: a.reserve_pct ?? 20 },
      };
      const out = await planRoute(request, 'admin');
      if ('error' in out) return fail(out.error);
      const r = out.route;
      const counts: Record<string, number> = {};
      for (const p of r.pois) counts[p.kind] = (counts[p.kind] ?? 0) + 1;
      const [none, d12, d3, d4, d5] = r.kmByDigits;
      return {
        route_id: remember({ route: r, request, label: request.mode === 'round' ? `${Math.round(r.km)} km loop` : `${Math.round(r.km)} km route` }),
        km: Math.round(r.km),
        hours: Math.round(r.hours * 10) / 10,
        repeated_km: Math.round(r.repeatedKm * 10) / 10,
        roads_longest_first: r.roads,
        km_by_road_number: { four_or_five_digits: Math.round(d4 + d5), three_digits: Math.round(d3), one_or_two_digits: Math.round(d12), no_number: Math.round(none) },
        fuel: {
          plan_within_km: r.fuel.planKm,
          stops: r.fuel.stops.map((s) => ({ at_km: Math.round(s.alongKm), name: s.name || 'fuel station', since_last_km: s.sinceLastKm, open_24h: !!s.open24, lat: s.lat, lon: s.lon })),
          warning: r.fuel.warning,
        },
        stops_along_by_kind: counts,
        note: 'Time is riding time without stops. Nothing is saved until save_route is called.',
      };
    }

    case 'stops_along': {
      const { route } = need(a.route_id);
      const kinds = new Set(Array.isArray(a.kinds) ? a.kinds : []);
      const limit = Math.min(200, Math.max(1, a.limit ?? 40));
      const list = route.pois.filter((p) => !kinds.size || kinds.has(p.kind));
      return {
        total: list.length,
        shown: Math.min(limit, list.length),
        stops: list.slice(0, limit).map((p) => ({ kind: p.kind, name: p.name, at_km: p.alongKm, off_route_km: p.offKm, lat: p.lat, lon: p.lon, ...(p.open24 ? { open_24h: true } : {}) })),
      };
    }

    case 'route_outline': {
      const { route } = need(a.route_id);
      const n = Math.min(12, Math.max(2, a.points ?? 8));
      const c = route.coords;
      const step = route.km / (n - 1);
      const picks = Array.from({ length: n }, (_, i) => ({ km: Math.round(step * i), p: c[Math.min(c.length - 1, Math.round(((c.length - 1) * i) / (n - 1)))] }));
      return picks.map(({ km, p }) => {
        const near = nearestPlace(p);
        return { about_km: km, place: near ? near.name : 'no town or village nearby', km_from_it: near?.km ?? null, lat: p[1], lon: p[0] };
      });
    }

    case 'places_near': {
      const p = toLonLat(a) ?? fail('lat and lon are required');
      const radius = Math.min(50, Math.max(0.2, a.radius_km ?? 10));
      return poisNear(p, radius, Array.isArray(a.kinds) ? a.kinds : [], Math.min(100, Math.max(1, a.limit ?? 30))).map((x) => ({
        kind: x.kind,
        name: x.name,
        km_away: x.km,
        lat: x.lat,
        lon: x.lon,
        ...(x.open24 ? { open_24h: true } : {}),
      }));
    }

    case 'save_route': {
      const { route, request } = need(a.route_id);
      const name = (typeof a.name === 'string' ? a.name.trim().slice(0, 60) : '') || 'Unnamed';
      const item: SavedRoute = {
        id: newId(),
        name,
        savedAt: new Date().toISOString(),
        mode: request.mode,
        start: request.start,
        end: request.mode === 'ab' && request.end ? { name: 'Destination', detail: '', point: request.end } : null,
        weights: request.weights,
        gravel: request.gravel,
        targetBy: request.target?.km != null ? 'km' : 'hours',
        hours: request.target?.hours ?? Math.min(24, Math.max(0.5, Math.round(route.hours * 2) / 2)),
        km: request.target?.km ?? Math.min(2000, Math.max(20, Math.round(route.km / 10) * 10)),
        seed: request.seed,
        route: { coords: trimCoords(route.coords), km: route.km, hours: route.hours, repeatedKm: route.repeatedKm, bbox: route.bbox, roads: route.roads },
      };
      const out = saveRoute(item);
      if ('error' in out) return fail(out.error);
      return { saved: true, id: item.id, name, note: 'It is under Saved (the star button) in the app.' };
    }

    case 'save_place': {
      const p = toLonLat(a) ?? fail('lat and lon are required');
      const place = { id: newId(), name: (typeof a.name === 'string' ? a.name.trim().slice(0, 60) : '') || 'Unnamed', detail: typeof a.note === 'string' ? a.note.trim().slice(0, 120) : '', point: p };
      const out = savePlace(place);
      if ('error' in out) return fail(out.error);
      return { saved: true, id: place.id, name: place.name };
    }

    case 'list_saved': {
      const f = listFavorites();
      return {
        routes: f.routes.map((r) => ({ id: r.id, name: r.name, km: Math.round(r.km), hours: Math.round(r.hours * 10) / 10, kind: r.mode === 'round' ? 'round trip' : 'a to b', saved: r.savedAt })),
        places: f.places.map((p) => ({ id: p.id, name: p.name, note: p.detail, lat: p.point[1], lon: p.point[0] })),
      };
    }

    case 'delete_saved': {
      if (a.type !== 'route' && a.type !== 'place') fail('type must be route or place');
      const before = listFavorites();
      const had = (a.type === 'route' ? before.routes : before.places).some((x) => x.id === a.id);
      if (!had) fail('Nothing saved with that id');
      deleteFavorite(a.type, a.id);
      return { deleted: true };
    }

    case 'export_gpx': {
      let coords: LonLat[];
      let label: string;
      if (a.saved_route_id) {
        const r = getRoute(a.saved_route_id) ?? fail('No saved route with that id');
        coords = r.route.coords;
        label = r.name;
      } else {
        const p = need(a.route_id);
        coords = p.route.coords;
        label = p.label;
      }
      const name = (typeof a.name === 'string' && a.name.trim().slice(0, 60)) || label;
      const safe = name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-') || 'route';
      const dir = join(process.cwd(), 'user-data', 'gpx');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${safe}.gpx`);
      writeFileSync(file, toGpx(name, coords));
      return { file, track_points: coords.length, route_points: Math.min(50, coords.length) };
    }
  }
  return fail(`Unknown tool ${name}`);
}

async function handle(msg: any) {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
  const error = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, 'Invalid request');
  if (msg.id === undefined) return null; // a notification: nothing to answer

  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params?.protocolVersion;
      return reply({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'motonav', version: '0.1.0' },
        instructions:
          'MotoNav plans motorcycle routes on back roads. Typical flow: find_place for coordinates, plan_route, then stops_along and route_outline to see what is on the way (search the web with those place names), and save_route when the rider is happy. Coordinates are lat/lon in degrees. Only Estonia and Finland are loaded.',
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      const name = msg.params?.name;
      if (!TOOLS.some((t) => t.name === name)) return error(-32602, `Unknown tool: ${name}`);
      try {
        const out = await call(name, msg.params?.arguments ?? {});
        return reply({ content: [{ type: 'text', text: JSON.stringify(out) }] });
      } catch (e) {
        // What went wrong goes back to the assistant as a tool error it can act on.
        const text = e instanceof ToolError ? e.message : 'The tool failed unexpectedly';
        return reply({ content: [{ type: 'text', text }], isError: true });
      }
    }
  }
  return error(-32601, `Method not found: ${msg.method}`);
}

// Browsers send an Origin header; command-line MCP clients do not. Refusing
// foreign origins stops a web page from driving this local server.
function allowed(req: Request) {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  if (!allowed(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  // The MCP works on the one local rider's files. On an install with sign-in
  // it is off until riders can have tokens of their own.
  const user = await rider();
  if (user instanceof NextResponse) return user;
  if (user.id !== 'local') return NextResponse.json({ error: 'The MCP is only for an install without sign-in' }, { status: 403 });
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 });
  }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.slice(0, 20).map(handle))).filter(Boolean);
    return out.length ? NextResponse.json(out) : new Response(null, { status: 202 });
  }
  const out = await handle(body);
  return out ? NextResponse.json(out) : new Response(null, { status: 202 });
}

// No server-initiated stream is offered.
export async function GET() {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}
