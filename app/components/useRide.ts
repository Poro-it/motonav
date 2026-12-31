'use client';

// The ride itself: follows the rider along the route, shows and speaks the
// next turn, warns of fuel stops and cameras, and finds a way back when the
// rider leaves the route.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import * as maplibregl from 'maplibre-gl';
import { planningRange, thirst } from '../lib/bike';
import { IRON_MAX_GAP_KM } from '../lib/ironbutt';
import { boxOf, eventsOnRoute, type RouteEvent } from '../lib/roadEventsOn';
import { bendWords, findBends, gradeOf, limitAt, type Bend, type Grade } from '../lib/curves';
import { createTurnMarks, nextLimit } from './app/turnMarks';
import {
  measure,
  metres,
  bearing,
  nextStep,
  pointAt,
  promptStage,
  rejoinKm,
  shownDistance,
  rejoinPoints,
  snap,
  spokenDistance,
  stepRoad,
  stepSpeech,
  stepTitle,
  type LonLat,
  type Step,
} from '@/lib/nav';

type Stop = { kind: string; name: string; alongKm: number; offKm: number; lon?: number; lat?: number; open24?: boolean };
export type RideRoute = {
  coords: LonLat[];
  km: number;
  hours: number;
  steps?: Step[];
  exact?: boolean; // an imported track taken as drawn: never replaced by a road route
  pois?: Stop[];
  fuel?: { stops: (Stop & { sinceLastKm?: number })[]; warning?: string | null; planKm?: number };
  ironbutt?: unknown; // set on an Iron Butt ride's plan
  events?: RouteEvent[]; // road works, closures, accidents and hazards reported on the route (on trial)
  limits?: [number, number, number][]; // signed speed limits, as [from km, to km, km/h]
};

export type RideView = {
  phase: 'riding' | 'rerouting' | 'arrived';
  // stage: 0 far, 1 early warning, 2 get ready, 3 turn now
  // then: the turn after it, when it comes so soon after this one that it must be known now
  turn: { title: string; road: string; distM: number; sign: number; exit?: number; stage: number; then: { sign: number; exit?: number; m: number } | null } | null;
  remainingKm: number;
  arriveAt: string; // clock time, "14:35"
  speedKmh: number;
  // `last`: no other station is in range, so this one cannot be skipped
  fuel: { name: string; km: number; last: boolean } | null;
  // the next stop of a kind the rider has switched on, when it is close
  nearby: { stop: Stop; km: number } | null;
  alongKm: number;
  offRoute: boolean;
  note: string;
  said: string; // last spoken line
  limit: number | null; // the signed speed limit here, km/h
  // the next bends, when curve notes are on: `m` is how far ahead it starts
  bends: { key: string; dir: 'left' | 'right'; grade: Grade; shape: Bend['shape']; m: number }[];
};

// The three ride views the view button cycles through. `zoom` is added to the
// automatic zoom; `top` is how far down the screen the rider sits (share of
// the height kept free above the map centre).
export type Camera = 'flat' | 'normal' | 'rider';
const CAMERAS: Record<Camera, { pitch: number; zoom: number; top: number }> = {
  flat: { pitch: 0, zoom: -1, top: 0.3 }, // plain map, heading up
  normal: { pitch: 55, zoom: 0, top: 0.4 },
  rider: { pitch: 80, zoom: 5.5, top: 0.45 }, // street level: about 20-30 m behind the bike, 3-5 m up, so the camera stays in the street
};
const CAMERA_ORDER: Camera[] = ['normal', 'rider', 'flat'];
const THEN_M = 300; // a turn this close after the next one is shown with it: "then ↰ 88 m"
// The turn after step n, when it is at most THEN_M after it.
function thenStep(steps: Step[], along: number[], n: number): { sign: number; exit?: number; m: number } | null {
  const at = (i: number) => along[Math.min(steps[i].at, along.length - 1)];
  for (let i = n + 1; i < steps.length; i++) {
    if (steps[i].sign === 0) continue;
    const m = (at(i) - at(n)) * 1000;
    return m <= THEN_M ? { sign: steps[i].sign, exit: steps[i].exit, m: Math.round(m / 10) * 10 } : null;
  }
  return null;
}
// The compass button: the map turns with the bike, or north stays up. Kept for the next ride.
const storedNorthUp = () => {
  try {
    return localStorage.getItem('motonav.northUp') === '1';
  } catch {
    return false;
  }
};
const storedCamera = (): Camera => {
  try {
    const v = localStorage.getItem('motonav.camera') as Camera | null;
    return v && v in CAMERAS ? v : 'normal';
  } catch {
    return 'normal';
  }
};

type Cam = { pos: LonLat; dir: number; km?: number; line?: LonLat[] };

const BUILDINGS = 'building-3d'; // the map style's 3D building layer
const SIGHT_WIDTH = 5; // metres kept clear either side of the line from camera to bike
const TURN_CLEAR_M = 40; // buildings this close to the next turn are left off, so its arrow is seen

const SIM_KMH = 80;
const SIM_SPEEDS = [1, 5, 20];

export function useRide(opts: {
  map: RefObject<maplibregl.Map | null>;
  route: RideRoute | null;
  setRoute: (r: any) => void;
  simulated: boolean;
  // every position the ride gets, for recording it: speed in m/s and height in m, null when unknown
  // `at` is given by a test ride, whose clock runs as fast as it is played
  onPoint?: (p: LonLat, speedMs: number | null, ele: number | null, accuracyM: number, at?: number) => void;
  kinds: string[]; // stop kinds switched on, as on the map
  curves?: () => boolean; // curve notes on (on trial, admins)
  // weights, gravel and bike for a reroute
  settings: () => { weights: unknown; gravel: boolean; rough?: boolean; shun?: unknown; bike: { rangeKm: number; reservePct: number; fastRangeKm?: number | null; cursor?: string; brands?: string[] } };
}) {
  const o = useRef(opts);
  o.current = opts;

  const [view, setView] = useState<RideView | null>(null);
  const [following, setFollowing] = useState(true);
  const [muted, setMuted] = useState(false);
  const [simSpeed, setSimSpeed] = useState(SIM_SPEEDS[0]);
  const [testRide, setTestRide] = useState(false);
  // When the rider paused the ride (ms), 0 when it is running.
  const [pausedAt, setPausedAt] = useState(0);
  const [camera, setCamera] = useState<Camera>(storedCamera);
  const [northUp, setNorthUp] = useState(storedNorthUp);
  const marks = useRef<ReturnType<typeof createTurnMarks> | null>(null);

  const st = useRef({
    active: false,
    iron: false, // an Iron Butt ride: remembered from the start, since a rerouted line no longer says so
    sim: false, // a test ride played along the route, no GPS
    coords: [] as LonLat[],
    along: [0] as number[],
    steps: [] as Step[],
    bends: [] as Bend[], // the bends of the line, for curve notes
    toldBends: new Set<number>(), // bends already called, by where they start (m)
    fromKm: 0,
    said: new Map<number, number>(), // step number -> prompt stage already spoken
    told: new Set<string>(), // fuel and camera prompts already spoken
    toldEvents: new Set<string>(), // road reports already spoken; kept through reroutes, so nothing is said twice
    events: null as RouteEvent[] | null, // the road reports as last asked for during this ride
    eventsFor: null as unknown, // the route line those belong to
    eventsAt: 0,
    lastFuel: -1, // alongKm of a fuel stop that cannot be skipped
    offCount: 0,
    offSince: 0,
    lastReroute: 0,
    gapM: 0, // how far from the rider the last new route began: over the tolerance means ground the map has no road for
    besideSaid: false, // 'no road here' is spoken once, not after every new route
    moveDir: null as number | null, // the way the rider last moved, kept between fixes
    uturnSaid: 0, // when 'make a U-turn' was last spoken
    turnFrom: null as LonLat | null, // where the heading was last worked out: at walking pace one fix is too short a step
    noNet: 0, // reroutes in a row that got no answer: riding without a connection
    rerouting: false,
    usedKm: 0, // ridden on this tank
    paused: false, // the rider pressed Pause: fuelling, eating
    pauseMoving: 0, // fixes in a row at road speed while paused
    lastFix: null as LonLat | null,
    lastFixAt: 0,
    fixEvery: 1000,
    // The map glides from `camFrom` to `camTo` between fixes.
    // `km` and `line` are set while on the route: then the glide runs along
    // the route line itself, not straight across a bend.
    camFrom: null as Cam | null,
    camTo: null as Cam | null,
    camAt: 0,
    camNow: null as Cam | null,
    zoom: 16,
    zoomTo: 16,
    zoomBias: 0, // the rider's own zoom, on top of the automatic one
    barH: 0, // height of the panel at the bottom of the ride screen, which covers the map
    barW: 0, // on a phone held sideways the panel is a column on the left instead: its width
    camera: 'normal' as Camera,
    northUp: false,
    needle: null as HTMLElement | null, // the compass button's needle, turned at every frame
    cursor: 'adventure' as string, // from the bike profile: a model name, or 'arrow'
    lens: { ...CAMERAS.normal }, // where the view is now, gliding to the chosen camera
    lastBearing: 0,
    simKm: 0,
    following: true,
    muted: false,
    simSpeed: SIM_SPEEDS[0],
    lastSaid: '',
    note: '',
  });
  const marker = useRef<maplibregl.Marker | null>(null);
  // The 3D bike that stands in for the arrow; loaded on the first ride that wants it.
  const bike = useRef<ReturnType<typeof import('../lib/bikeLayer').createBikeLayer> | null>(null);
  // Street level: buildings standing between the camera and the bike are
  // taken off the map, so a corner never fills the screen with a wall.
  // The next turn too: with the 3D ground on, lines are painted onto the ground, so buildings in
  // front of a junction would hide the turn arrow drawn there (turnMarks.ts).
  const sight = useRef<{ base: unknown; at: LonLat | null; dir: number; open: unknown; turn: LonLat | null }>({ base: undefined, at: null, dir: 0, open: null, turn: null });
  const setBuildings = (m: maplibregl.Map) => {
    const c = sight.current;
    const parts = [c.base, c.at ? c.open : null, c.turn ? ['>', ['distance', { type: 'Point', coordinates: c.turn }], TURN_CLEAR_M] : null].filter(Boolean);
    m.setFilter(BUILDINGS, (parts.length > 1 ? ['all', ...parts] : (parts[0] ?? null)) as maplibregl.FilterSpecification | null);
  };
  const clearTurn = (m: maplibregl.Map, at: LonLat | null) => {
    const c = sight.current;
    if (!m.getLayer(BUILDINGS)) return;
    if (c.base === undefined) c.base = m.getFilter(BUILDINGS) ?? null;
    if (c.turn?.[0] === at?.[0] && c.turn?.[1] === at?.[1]) return;
    c.turn = at;
    setBuildings(m);
  };
  const clearSight = (m: maplibregl.Map, pos: LonLat | null, dir = 0) => {
    const c = sight.current;
    if (!m.getLayer(BUILDINGS)) return;
    if (c.base === undefined) c.base = m.getFilter(BUILDINGS) ?? null;
    if (!pos) {
      if (c.at) {
        c.at = null;
        setBuildings(m);
      }
      return;
    }
    // Re-filtering rebuilds the building tiles: only after a real move or turn.
    if (c.at && metres(c.at, pos) < 8 && Math.abs(((dir - c.dir + 540) % 360) - 180) < 8) return;
    c.at = pos;
    c.dir = dir;
    // from behind the camera to a little past the bike
    const lat = (pos[1] * Math.PI) / 180;
    const back = ((m.getContainer().clientHeight * 1.5 * 78271.5 * Math.cos(lat)) / 2 ** m.getZoom()) * 1.3 + 10;
    const step = (d: number): LonLat => [
      pos[0] + (Math.sin((dir * Math.PI) / 180) * d) / (111320 * Math.cos(lat)),
      pos[1] + (Math.cos((dir * Math.PI) / 180) * d) / 110540,
    ];
    const line = { type: 'LineString', coordinates: [step(-back), step(6)] };
    c.open = ['>', ['distance', line], SIGHT_WIDTH];
    setBuildings(m);
  };
  const watch = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const raf = useRef(0);
  const lock = useRef<{ release: () => Promise<void> } | null>(null);

  // The best English voice the device has. Browsers list their flat built-in
  // voices first; the natural-sounding ones have to be asked for by name.
  const voice = useRef<SpeechSynthesisVoice | null>(null);
  useEffect(() => {
    if (typeof speechSynthesis === 'undefined') return;
    const pick = () => {
      const rank = (v: SpeechSynthesisVoice) =>
        (/natural|neural/i.test(v.name) ? 8 : 0) +
        (/google/i.test(v.name) ? 4 : 0) +
        (/enhanced|premium/i.test(v.name) ? 4 : 0) +
        (v.lang.replace('_', '-') === 'en-GB' ? 2 : 0) +
        (v.localService ? 0 : 1);
      const en = speechSynthesis.getVoices().filter((v) => /^en[-_]/i.test(v.lang));
      voice.current = en.sort((a, b) => rank(b) - rank(a))[0] ?? null;
    };
    pick();
    speechSynthesis.addEventListener('voiceschanged', pick);
    return () => speechSynthesis.removeEventListener('voiceschanged', pick);
  }, []);

  // `urgent` lines (turn now, recalculating) interrupt whatever is being
  // said; the rest wait their turn, so no prompt is cut off half-way.
  const say = (text: string, urgent = false) => {
    const s = st.current;
    s.lastSaid = text;
    if (s.muted || typeof speechSynthesis === 'undefined') return;
    try {
      const u = new SpeechSynthesisUtterance(text);
      if (voice.current) u.voice = voice.current;
      u.lang = voice.current?.lang ?? 'en-GB';
      u.rate = 0.95;
      if (urgent && (speechSynthesis.speaking || speechSynthesis.pending)) {
        speechSynthesis.cancel();
        // Speaking in the same tick as a cancel is dropped by some browsers.
        setTimeout(() => speechSynthesis.speak(u), 80);
      } else speechSynthesis.speak(u);
    } catch {
      /* no voice on this device: the banner still shows the turn */
    }
  };

  // A new line to follow: at the start of a ride and after every reroute.
  useEffect(() => {
    const s = st.current;
    const r = opts.route;
    if (!r) return;
    s.coords = r.coords;
    s.along = measure(r.coords);
    s.steps = r.steps ?? [];
    s.bends = findBends(r.coords, s.along, s.steps);
    s.toldBends = new Set();
    s.fromKm = 0;
    s.simKm = 0;
    s.said = new Map();
    s.told = new Set();
    s.offCount = 0;
    s.offSince = 0;
    // Only a new line resets the ride; a changed fuel plan on the same line does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.route?.coords]);

  const keepAwake = async () => {
    try {
      lock.current = (await (navigator as any).wakeLock?.request('screen')) ?? null;
    } catch {
      /* not allowed here (plain http, or battery saver): the screen may dim */
    }
  };

  const reroute = async (p: LonLat, heading: number | null) => {
    const s = st.current;
    s.rerouting = true;
    s.lastReroute = Date.now();
    if (!s.noNet && s.gapM <= 45 && Date.now() - s.uturnSaid > 90000) say('Recalculating', true);
    try {
      const base = rejoinKm(s.coords, s.along, p, s.fromKm);
      const set = o.current.settings();
      const res = await fetch('/api/route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify({
          mode: 'ab',
          start: p,
          via: rejoinPoints(s.coords, s.along, base, 15),
          end: s.coords[s.coords.length - 1],
          weights: set.weights,
          gravel: set.gravel,
          rough: set.rough === true,
          ...(set.shun ? { shun: set.shun } : {}),
          // an Iron Butt ride keeps its rule through every reroute: a fuel receipt at most 540 km apart, any chain
          bike: { ...set.bike, usedKm: s.usedKm, ...(s.iron ? { maxGapKm: IRON_MAX_GAP_KM, brands: [] } : {}) },
          ...(heading != null ? { heading } : {}),
        }),
      });
      const data = await res.json();
      if (!s.active) return;
      s.noNet = 0;
      if (res.ok && Array.isArray(data.coords)) {
        s.note = '';
        s.gapM = metres(p, data.coords[0]);
        o.current.setRoute(data);
      } else {
        s.note = 'No way back to the route found yet';
      }
    } catch {
      // No connection: the rider is shown the way back to the route instead (in onFix).
      s.noNet++;
    } finally {
      s.rerouting = false;
    }
  };

  const onFix = (p: LonLat, speedMs: number | null, heading: number | null, accuracyM: number) => {
    const s = st.current;
    const route = o.current.route;
    if (!s.active || !route || s.coords.length < 2) return;
    const now = Date.now();
    if (s.note.startsWith('No GPS')) s.note = '';

    // Paused: walking the bike round a station is not riding. Nothing is
    // counted, announced or rerouted. Riding off without pressing Resume
    // (four fixes in a row over 20 km/h) resumes by itself.
    if (s.paused) {
      s.pauseMoving = !s.sim && (speedMs ?? 0) * 3.6 > 20 ? s.pauseMoving + 1 : 0;
      s.lastFix = p;
      s.lastFixAt = now;
      if (s.pauseMoving < 4) return;
      s.paused = false;
      setPausedAt(0);
      say('Navigation resumed');
    }

    if (s.lastFix) {
      const d = metres(s.lastFix, p);
      // Some devices give no speed or heading: work them out from movement.
      const dt = (now - s.lastFixAt) / 1000;
      if (dt > 0.2 && dt < 10) {
        if (speedMs == null) speedMs = Math.min(90, d / dt);
        if (heading == null && d > 4) heading = bearing(s.lastFix, p);
      }
      // Slower than that (on foot, pushing the bike): the heading comes from the last 8 m moved.
      s.turnFrom ??= s.lastFix;
      if (metres(s.turnFrom, p) > 8) {
        if (heading == null) heading = bearing(s.turnFrom, p);
        s.turnFrom = p;
      }
      if (heading != null) s.moveDir = heading;
      // Tank used: a kilometre at 140 counts for more than one at 90.
      const b = o.current.settings().bike;
      if (d < 1000) s.usedKm += (d / 1000) * thirst(b.rangeKm, b.fastRangeKm, s.sim ? 0 : (speedMs ?? 0) * 3.6);
    }
    speedMs ??= 0;
    // Time between fixes sets how long the map takes to glide to this one.
    s.fixEvery = s.lastFixAt ? Math.min(2000, Math.max(250, now - s.lastFixAt)) : 1000;
    s.lastFix = p;
    s.lastFixAt = now;
    // the bottom panel grows and shrinks with its lines: measured at every position. On a phone
    // held sideways it is a column on the left (globals.css), so it covers the map's left side.
    const bar = document.querySelector('.ridebar') as HTMLElement | null;
    const side = matchMedia('(orientation: landscape) and (max-height: 540px)').matches;
    s.barH = side ? 0 : (bar?.offsetHeight ?? 0);
    s.barW = side ? (bar?.getBoundingClientRect().right ?? 0) : 0;

    // On the route means near the part just ahead; a rider who cut a corner
    // is picked up again where they come back onto the line.
    const tol = Math.max(45, Math.min(accuracyM * 1.5, 120));
    let hit = snap(s.coords, s.along, p, s.fromKm - 0.05, s.fromKm + 1.5);
    if (!hit || hit.offM > tol) {
      const back = rejoinKm(s.coords, s.along, p, s.fromKm);
      const ahead = snap(s.coords, s.along, p, back - 0.2, back + 0.4);
      if (ahead && ahead.offM <= 30 && ahead.alongKm > s.fromKm) hit = ahead;
    }
    const on = !!hit && hit.offM <= tol;
    if (on) {
      s.fromKm = hit!.alongKm;
      s.offCount = 0;
      s.offSince = 0;
      s.gapM = 0;
      s.besideSaid = false;
      s.note = '';
      s.noNet = 0;
      s.told.delete('nonet');
      s.told.delete('offtrack');
      // On the line but moving slowly back along it.
      if (speedMs > 0.5 && speedMs < 4 && s.moveDir != null && Math.abs(((s.moveDir - hit!.bearing + 540) % 360) - 180) > 120) {
        s.note = 'You are going against the route. Turn around.';
        if (now - s.uturnSaid > 45000) {
          s.uturnSaid = now;
          say('Make a U-turn. You are going against the route.', true);
        }
      }
    } else {
      s.offCount++;
      if (!s.offSince) s.offSince = now;
      // A track taken as drawn is never swapped for a road route: the rider
      // is pointed back to the line instead.
      const exact = route.exact === true;
      const away = s.offCount >= 3 && now - s.offSince > 4000;
      // The last new route began well away from the rider and they are still
      // about that far from it: they are on ground the map has no road for (a
      // yard, a path, a car park). Asking again every 12 s gives the same
      // route: show the way to it instead, and ask once a minute.
      const near = s.gapM > tol ? snap(s.coords, s.along, p, s.fromKm, s.along[s.along.length - 1]) : null;
      const beside = !exact && !!near && near.offM <= s.gapM + 40;
      // Slowly back along the route (on foot, pushing the bike, creeping the
      // wrong way down a one-way street): a new route would only start the
      // same way again, so the rider is told to turn round instead.
      const behind = speedMs < 4 && s.moveDir != null ? snap(s.coords, s.along, p, Math.max(0, s.fromKm - 1), s.fromKm + 0.05) : null;
      const against = !exact && !!behind && behind.offM <= 150 && Math.abs(((s.moveDir! - behind.bearing + 540) % 360) - 180) > 120;
      if (against) {
        s.note = 'You are going against the route. Turn around.';
        if (now - s.uturnSaid > 45000) {
          s.uturnSaid = now;
          say('Make a U-turn. You are going against the route.', true);
        }
      }
      // Without a connection a new route cannot be had: ask again once a
      // minute, quietly, and meanwhile point the way back to the route.
      if (!exact && away && !s.rerouting) {
        if (navigator.onLine === false) s.noNet ||= 1;
        else if (now - s.lastReroute > (s.noNet || beside || against ? 60000 : 12000)) void reroute(p, speedMs > 2 ? heading : null);
      }
      if (!against && (s.noNet || beside || (exact && away))) {
        const back = snap(s.coords, s.along, p, s.fromKm, s.along[s.along.length - 1]);
        if (back) {
          const rel = ((bearing(p, back.point) - (heading ?? s.lastBearing) + 540) % 360) - 180;
          const side = Math.abs(rel) < 30 ? 'ahead' : Math.abs(rel) > 150 ? 'behind you' : rel > 0 ? 'to your right' : 'to your left';
          s.note = exact ? `The track is ${shownDistance(back.offM)} ${side}.` : s.noNet ? `No connection. The route is ${shownDistance(back.offM)} ${side}.` : `No road here on the map. The route is ${shownDistance(back.offM)} ${side}.`;
          const key = exact ? 'offtrack' : s.noNet ? 'nonet' : 'beside';
          if (!s.told.has(key) && !(key === 'beside' && s.besideSaid)) {
            s.told.add(key);
            if (key === 'beside') s.besideSaid = true;
            say(exact ? 'Off the track. Follow the map back to it.' : s.noNet ? 'No connection. Follow the map back to the route.' : 'No road here on the map. Follow the map to the route.', true);
          }
        }
      }
    }

    const total = s.along[s.along.length - 1];
    const remainingKm = Math.max(0, total - s.fromKm);
    const pos = on ? hit!.point : p;
    const dir = on ? hit!.bearing : (heading ?? s.lastBearing);
    s.lastBearing = dir;

    // --- arrival ---
    if (on && remainingKm < 0.04) {
      say('You have arrived', true);
      finish();
      setView((v) => v && { ...v, phase: 'arrived', turn: null, remainingKm: 0, speedKmh: 0, said: s.lastSaid, note: '' });
      return;
    }

    // --- next turn ---
    const nx = on ? nextStep(s.steps, s.along, s.fromKm) : null;
    if (nx && nx.step.sign !== 4) {
      const stage = promptStage(nx.distM, speedMs);
      if (stage > (s.said.get(nx.n) ?? 0)) {
        s.said.set(nx.n, stage);
        say(stepSpeech(nx.step, stage === 3 ? null : nx.distM), stage === 3);
      }
    }

    // --- speed limit and curve notes ---
    const limit = on ? limitAt(route.limits, s.fromKm) : null;
    // the next turn and the next limit sign, drawn on the map (redrawn only when they change)
    const mm = o.current.map.current;
    if (mm) {
      marks.current ??= createTurnMarks();
      marks.current.show(mm, s.coords, s.along, on && nx ? { n: nx.n, at: nx.step.at, sign: nx.step.sign, exit: nx.step.exit } : null, on ? nextLimit(route.limits, s.fromKm, limit) : null);
      clearTurn(mm, on && nx && nx.step.sign !== 4 ? s.coords[Math.min(nx.step.at, s.coords.length - 1)] : null);
    }
    const bends: RideView['bends'] = [];
    if (on && o.current.curves?.()) {
      const kmh = s.sim ? SIM_KMH : speedMs * 3.6;
      // a call comes about seven seconds before the bend, earlier at speed
      const lead = Math.min(350, Math.max(120, (kmh / 3.6) * 7));
      // the turn prompts speak for junctions: a bend right by one is left to them
      const turnNear = (km: number) => !!nx && nx.step.sign !== 0 && Math.abs(s.fromKm + nx.distM / 1000 - km) < 0.15;
      // only bends still ahead: the one the rider is in has been called already
      const ahead = s.bends.filter((b) => b.fromKm > s.fromKm + 0.005 && b.fromKm - s.fromKm <= 1.2);
      const graded = ahead
        .map((b) => ({ b, g: gradeOf(b, limitAt(route.limits, b.apexKm), kmh) }))
        .filter((x): x is { b: Bend; g: Grade } => !!x.g && !turnNear(x.b.apexKm));
      graded.slice(0, 3).forEach(({ b, g }) => bends.push({ key: `${Math.round(b.fromKm * 1000)}`, dir: b.dir, grade: g, shape: b.shape, m: Math.max(0, (b.fromKm - s.fromKm) * 1000) }));
      // spoken only at riding speed: in a queue or a town crawl it is noise
      if (kmh >= 30 || s.sim) {
        graded.forEach(({ b, g }, n) => {
          const id = Math.round(b.fromKm * 1000);
          const m = (b.fromKm - s.fromKm) * 1000;
          if (s.toldBends.has(id) || m > lead || m < 40) return;
          s.toldBends.add(id);
          // a bend straight after this one is called with it, the way a co-driver does
          const next = graded[n + 1];
          const into = next && next.b.fromKm - b.toKm <= 0.06 ? next : null;
          if (into) s.toldBends.add(Math.round(into.b.fromKm * 1000));
          say(`${bendWords(g, b)}${into ? `, into ${bendWords(into.g, into.b).toLowerCase()}` : ''}`);
        });
      }
    }

    // --- fuel stops and cameras ---
    let fuel: RideView['fuel'] = null;
    if (on) {
      (route.fuel?.stops ?? []).forEach((f) => {
        const n = f.alongKm.toFixed(2); // stops can be replaced mid-ride, so not by position
        const km = f.alongKm - s.fromKm;
        if (km < -0.3) {
          // Passed a planned stop: the plan assumes the tank was filled there.
          if (!s.told.has(`passed${n}`)) {
            s.told.add(`passed${n}`);
            s.usedKm = 0;
          }
          return;
        }
        if (!fuel) fuel = { name: f.name || 'fuel station', km: Math.max(0, km), last: s.lastFuel === f.alongKm };
        const name = f.name ? `: ${f.name}` : '';
        if (km <= 0.6 && !s.told.has(`fuelB${n}`)) {
          s.told.add(`fuelB${n}`).add(`fuelA${n}`);
          say(`Fuel stop in ${spokenDistance(Math.max(50, km * 1000))}${name}`);
        } else if (km <= 5 && !s.told.has(`fuelA${n}`)) {
          s.told.add(`fuelA${n}`);
          say(`Fuel stop in ${spokenDistance(km * 1000)}${name}`);
        }
      });
      // --- road reports: spoken once each, a little before the place ---
      if (route.events) {
        // a rerouted line brings its own list; between reroutes the list is asked for again every two minutes,
        // so an accident reported after the start is still announced
        if (s.eventsFor !== route.coords) {
          s.eventsFor = route.coords;
          s.events = route.events;
          s.eventsAt = Date.now();
        } else if (Date.now() - s.eventsAt > 120000) {
          s.eventsAt = Date.now();
          const line = route.coords;
          // the next 200 km are enough: what lies further is asked for when it comes nearer
          const ahead = line.filter((_, n) => s.along[n] >= s.fromKm - 1 && s.along[n] <= s.fromKm + 200);
          if (ahead.length > 1) {
            const b = boxOf(ahead);
            fetch(`/api/roadevents?bbox=${b.map((v) => v.toFixed(3)).join(',')}`)
              .then((r) => (r.ok ? r.json() : null))
              .then((d) => {
                if (!d || s.eventsFor !== line) return;
                const fresh = eventsOnRoute(line, d.events ?? []);
                // beyond the stretch that was asked about, the earlier list still holds
                s.events = [...fresh, ...(s.events ?? []).filter((e) => e.alongKm > s.fromKm + 200)];
              })
              .catch(() => {});
          }
        }
        for (const e of s.events ?? []) {
          const km = e.alongKm - s.fromKm;
          // a queue is announced from far off: on a road with no speed limit its tail comes up fast
          const reach = e.kind === 'jam' ? 4 : e.kind === 'works' ? 0.6 : 1.5;
          if (km > 0.05 && km <= reach && !s.toldEvents.has(e.id)) {
            s.toldEvents.add(e.id);
            say(e.kind === 'jam' ? `Queue ahead in ${spokenDistance(Math.max(100, km * 1000))}. Slow down` : e.kind === 'closed' ? 'Road closed ahead' : e.kind === 'accident' ? 'Accident ahead' : e.kind === 'hazard' ? 'Hazard on the road ahead' : 'Road works ahead');
          }
        }
      }
      if (o.current.kinds.includes('camera')) {
        (route.pois ?? []).forEach((c, n) => {
          if (c.kind !== 'camera') return;
          const km = c.alongKm - s.fromKm;
          if (km > 0 && km <= 0.5 && !s.told.has(`cam${n}`)) {
            s.told.add(`cam${n}`);
            say('Speed camera ahead');
          }
        });
      }
    }

    // The next stop ahead that is switched on, within 3 km. Planned fuel has
    // its own line, so other stations are left out here.
    let nearby: RideView['nearby'] = null;
    if (on) {
      const kinds = o.current.kinds;
      for (const x of route.pois ?? []) {
        const km = x.alongKm - s.fromKm;
        if (km <= 0.05 || km > 3 || x.kind === 'fuel' || !kinds.includes(x.kind)) continue;
        if (!nearby || km < nearby.km) nearby = { stop: x, km };
      }
    }

    // --- screen ---
    const hoursLeft = route.km > 0 ? (route.hours * remainingKm) / route.km : 0;
    const arrive = new Date(now + hoursLeft * 3.6e6);
    setView({
      phase: s.rerouting ? 'rerouting' : 'riding',
      turn: nx
        ? { title: stepTitle(nx.step), road: stepRoad(nx.step), distM: nx.distM, sign: nx.step.sign, exit: nx.step.exit, stage: promptStage(nx.distM, speedMs), then: thenStep(s.steps, s.along, nx.n) }
        : null,
      remainingKm,
      arriveAt: `${String(arrive.getHours()).padStart(2, '0')}:${String(arrive.getMinutes()).padStart(2, '0')}`,
      speedKmh: Math.round(speedMs * 3.6),
      fuel,
      nearby,
      alongKm: s.fromKm,
      offRoute: !on,
      note: s.note,
      said: s.lastSaid,
      limit,
      bends,
    });

    // The frame loop glides the map and the rider's arrow to this spot.
    const to: Cam = on ? { pos, dir, km: s.fromKm, line: s.coords } : { pos, dir };
    s.camFrom = s.camNow ?? to;
    s.camTo = to;
    s.camAt = performance.now();
    // closer in town, further out at speed (a test ride shows road speed)
    const shown = s.sim ? SIM_KMH / 3.6 : speedMs;
    s.zoomTo = shown > 25 ? 14.5 : shown > 14 ? 15.2 : 16;
  };

  // One step of the glide, every screen frame.
  const frame = () => {
    const s = st.current;
    raf.current = requestAnimationFrame(frame);
    const m = o.current.map.current;
    if (!m || !s.camFrom || !s.camTo) return;
    const t = Math.min(1, (performance.now() - s.camAt) / s.fixEvery);
    const turn = ((s.camTo.dir - s.camFrom.dir + 540) % 360) - 180; // the short way round
    let now: Cam;
    const a = s.camFrom;
    const b = s.camTo;
    if (a.km != null && b.km != null && a.line === s.coords && b.line === s.coords && b.km >= a.km) {
      // on the route at both ends: follow the line, bends and all
      const km = a.km + (b.km - a.km) * t;
      const at = pointAt(s.coords, s.along, km);
      // the line's heading steps at every corner point: ease into it
      const prev = s.camNow?.dir ?? at.bearing;
      const swing = ((at.bearing - prev + 540) % 360) - 180;
      now = { pos: at.point, dir: (prev + swing * 0.2 + 360) % 360, km, line: s.coords };
    } else {
      now = {
        pos: [a.pos[0] + (b.pos[0] - a.pos[0]) * t, a.pos[1] + (b.pos[1] - a.pos[1]) * t] as LonLat,
        dir: (a.dir + turn * t + 360) % 360,
      };
    }
    const first = !s.camNow;
    s.camNow = now;
    // for the automated ride tests: where the cursor is drawn
    if (process.env.NODE_ENV !== 'production') Object.assign(window, { __motonavCursor: now.pos, __motonavMap: m });
    if (!marker.current) {
      const el = document.createElement('div');
      el.className = 'puck';
      marker.current = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat(now.pos).addTo(m);
    }
    // From street level an arrow lying on the road is a sliver: there it
    // stands up facing the rider, and is larger.
    const low = s.following && s.camera === 'rider';
    const mk = marker.current;
    if (low !== mk.getElement().classList.contains('fpv')) {
      mk.getElement().classList.toggle('fpv', low);
      mk.setPitchAlignment(low ? 'viewport' : 'map');
      mk.setRotationAlignment(low ? 'viewport' : 'map');
    }
    mk.setLngLat(now.pos).setRotation(low ? 0 : now.dir);
    // The bike model replaces the arrow, except seen from straight above,
    // where an arrow shows the heading better.
    const model = s.cursor !== 'arrow' && s.camera !== 'flat' ? bike.current : null;
    if (model) {
      if (!m.getLayer(model.layer.id)) m.addLayer(model.layer);
      model.set(now.pos, now.dir, low ? 0 : 60, s.cursor);
    } else bike.current?.hide();
    mk.getElement().style.visibility = model ? 'hidden' : '';
    clearSight(m, low ? now.pos : null, now.dir);
    // the compass needle shows where north is on the screen
    if (!s.needle?.isConnected) s.needle = document.querySelector('.ride-zoom .compass .needle');
    if (!s.following) {
      if (s.needle) s.needle.style.transform = `rotate(${-m.getBearing()}deg)`;
      return;
    }
    s.zoom = first ? s.zoomTo : s.zoom + (s.zoomTo - s.zoom) * 0.03;
    // a change of view swings over in about a second instead of snapping
    const want = CAMERAS[s.camera];
    const k = first ? 1 : 0.07;
    s.lens.pitch += (want.pitch - s.lens.pitch) * k;
    s.lens.zoom += (want.zoom - s.lens.zoom) * k;
    s.lens.top += (want.top - s.lens.top) * k;
    // north up: not at street level, where the camera must look the way the bike goes
    const up = s.northUp && s.camera !== 'rider';
    if (s.needle) s.needle.style.transform = `rotate(${up ? 0 : -now.dir}deg)`;
    m.jumpTo({
      center: now.pos,
      bearing: up ? 0 : now.dir,
      pitch: s.lens.pitch,
      zoom: Math.min(22, Math.max(8, s.zoom + s.zoomBias + s.lens.zoom)),
      // The rider sits in the lower part of the map that can be seen, the road
      // ahead above. The panel at the bottom covers the map, so it is left out:
      // otherwise the bike ends up beside or under it.
      // with north up the road ahead can lie any way, so the rider sits in the middle
      padding: { top: (m.getContainer().clientHeight - s.barH) * (up ? 0.5 : s.lens.top), bottom: s.barH, left: s.barW, right: 0 },
    });
  };

  // Stops the position feed; the screen keeps its last state.
  const finish = () => {
    const s = st.current;
    s.active = false;
    marks.current?.clear(o.current.map.current);
    if (watch.current != null) navigator.geolocation.clearWatch(watch.current);
    watch.current = null;
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    cancelAnimationFrame(raf.current);
    void lock.current?.release().catch(() => {});
    lock.current = null;
  };

  // `test` plays the ride along the route instead of following GPS. It is
  // always a test ride when a test location is set: there is no real position.
  // `from` continues a ride that was stopped for later: where it was on the
  // line, and what the tank had used.
  const start = (test = false, from?: { alongKm: number; usedKm: number }) => {
    const s = st.current;
    const route = o.current.route;
    if (s.active || !route) return;
    const sim = test || o.current.simulated;
    setTestRide(sim);
    Object.assign(s, {
      active: true,
      iron: !!route.ironbutt,
      sim,
      fromKm: from?.alongKm ?? 0,
      simKm: from?.alongKm ?? 0,
      said: new Map(),
      told: new Set(),
      toldEvents: new Set(),
      events: null,
      eventsFor: null,
      lastFuel: -1,
      offCount: 0,
      offSince: 0,
      lastReroute: 0,
      gapM: 0,
      besideSaid: false,
      moveDir: null,
      uturnSaid: 0,
      turnFrom: null,
      noNet: 0,
      rerouting: false,
      usedKm: from?.usedKm ?? 0,
      paused: false,
      pauseMoving: 0,
      lastFix: null,
      lastFixAt: 0,
      camFrom: null,
      camTo: null,
      camNow: null,
      zoomBias: 0,
      camera: storedCamera(),
      northUp: storedNorthUp(),
      needle: null,
      cursor: o.current.settings().bike.cursor ?? 'adventure',
      following: true,
      note: '',
      lastSaid: '',
    });
    // Fuel stops already behind a continued ride were filled at, or not, on
    // the day they were passed: they must not empty the tank count now.
    if (from) for (const f of route.fuel?.stops ?? []) if (f.alongKm - from.alongKm < -0.3) s.told.add(`passed${f.alongKm.toFixed(2)}`);
    setFollowing(true);
    setPausedAt(0);
    setView({
      phase: 'riding',
      turn: null,
      remainingKm: Math.max(0, route.km - (from?.alongKm ?? 0)),
      arriveAt: '',
      speedKmh: 0,
      fuel: null,
      nearby: null,
      alongKm: from?.alongKm ?? 0,
      offRoute: false,
      note: sim ? '' : 'Waiting for GPS…',
      said: '',
      limit: null,
      bends: [],
    });
    if (s.cursor !== 'arrow' && !bike.current)
      void import('../lib/bikeLayer').then((mod) => (bike.current = mod.createBikeLayer())).catch(() => {
        /* the arrow stays */
      });
    say(from ? 'Navigation continued' : 'Navigation started');
    void keepAwake();
    raf.current = requestAnimationFrame(frame);

    if (sim) {
      let last = Date.now();
      let clock = last; // the ride's own time: a test at 20× covers 20 seconds in one
      timer.current = setInterval(() => {
        const now = Date.now();
        if (s.paused) {
          last = now;
          return;
        }
        const kmh = SIM_KMH * s.simSpeed;
        s.simKm += (kmh * (now - last)) / 3.6e6;
        clock += (now - last) * s.simSpeed;
        last = now;
        const at = pointAt(s.coords, s.along, s.simKm);
        o.current.onPoint?.(at.point, SIM_KMH / 3.6, null, 5, clock);
        onFix(at.point, kmh / 3.6, at.bearing, 5);
      }, 250);
    } else if (navigator.geolocation) {
      watch.current = navigator.geolocation.watchPosition(
        (pos) => {
          const speed = pos.coords.speed != null && !Number.isNaN(pos.coords.speed) ? pos.coords.speed : null;
          o.current.onPoint?.([pos.coords.longitude, pos.coords.latitude], speed, pos.coords.altitude ?? null, pos.coords.accuracy ?? 30);
          onFix(
            [pos.coords.longitude, pos.coords.latitude],
            speed,
            pos.coords.heading != null && !Number.isNaN(pos.coords.heading) ? pos.coords.heading : null,
            pos.coords.accuracy ?? 30,
          );
        },
        () => {
          s.note = 'No GPS position. Check that location is allowed for this page.';
          setView((v) => v && { ...v, note: s.note });
        },
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 },
      );
    } else {
      setView((v) => v && { ...v, note: 'This browser gives no location.' });
    }
  };

  // Pause for fuel or food: the position is still shown when the ride goes
  // on, but nothing is tracked meanwhile. `filled` starts a new tank.
  const pause = () => {
    const s = st.current;
    if (!s.active || s.paused) return;
    s.paused = true;
    s.pauseMoving = 0;
    setPausedAt(Date.now());
    setView((v) => v && { ...v, speedKmh: 0 });
  };
  const resume = (filled = false) => {
    const s = st.current;
    if (!s.paused) return;
    s.paused = false;
    if (filled) s.usedKm = 0;
    s.offCount = 0;
    s.offSince = 0;
    setPausedAt(0);
  };

  // Where the ride stands, for keeping it to continue later.
  const progress = () => ({ alongKm: st.current.fromKm, usedKm: st.current.usedKm, test: st.current.sim });

  const stop = () => {
    finish();
    st.current.paused = false;
    setPausedAt(0);
    marker.current?.remove();
    marker.current = null;
    bike.current?.hide();
    if (o.current.map.current) {
      clearSight(o.current.map.current, null);
      clearTurn(o.current.map.current, null);
    }
    try {
      speechSynthesis.cancel();
    } catch {
      /* no voice */
    }
    setView(null);
    o.current.map.current?.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 500 });
  };

  // A finger on the map stops it following, until Re-centre is tapped.
  useEffect(() => {
    if (!view) return;
    const m = opts.map.current;
    if (!m) return;
    const let_go = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return;
      st.current.following = false;
      setFollowing(false);
    };
    m.on('dragstart', let_go);
    m.on('rotatestart', let_go);
    // Zooming must not stop the map following. The map's own zoom gestures
    // would be cancelled by the per-frame camera update, so wheel and pinch
    // are read here and kept as the rider's zoom on top of the automatic one.
    m.scrollZoom.disable();
    m.touchZoomRotate.disable();
    m.doubleClickZoom.disable();
    const el = m.getCanvasContainer();
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomBy(-e.deltaY / 400);
    };
    let spread = 0;
    const pinch = (e: TouchEvent) => {
      if (e.touches.length !== 2) {
        spread = 0;
        return;
      }
      e.preventDefault();
      e.stopPropagation(); // two fingers zoom; they must not drag the map away
      const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      if (spread && d) zoomBy(Math.log2(d / spread));
      spread = d;
    };
    const lift = () => {
      spread = 0;
    };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('touchstart', pinch, { passive: false, capture: true });
    el.addEventListener('touchmove', pinch, { passive: false, capture: true });
    el.addEventListener('touchend', lift);
    const awake = () => {
      if (document.visibilityState === 'visible' && st.current.active) void keepAwake();
    };
    document.addEventListener('visibilitychange', awake);
    return () => {
      m.off('dragstart', let_go);
      m.off('rotatestart', let_go);
      m.scrollZoom.enable();
      m.touchZoomRotate.enable();
      m.doubleClickZoom.enable();
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('touchstart', pinch, { capture: true });
      el.removeEventListener('touchmove', pinch, { capture: true });
      el.removeEventListener('touchend', lift);
      document.removeEventListener('visibilitychange', awake);
    };
    // Bound once per ride, not on every position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!view]);

  useEffect(() => () => finish(), []); // leaving the page ends the feed

  // "Not this one": drop the coming fuel stop and plan the next station
  // ahead that the tank still reaches. Refused when there is none.
  const skipFuel = useCallback(() => {
    const s = st.current;
    const route = o.current.route;
    if (!s.active || !route?.fuel) return;
    const stops = route.fuel.stops;
    const idx = stops.findIndex((f) => f.alongKm - s.fromKm >= -0.3);
    if (idx < 0) return;
    const cur = stops[idx];
    const bike = o.current.settings().bike;
    // the same sum as the server's plan (lib/plan.ts): the fast-riding range on a fast route, and the plan's own limit
    const fullKm = planningRange(bike.rangeKm, bike.fastRangeKm, route.hours > 0 ? route.km / route.hours : 0);
    const planKm = route.fuel.planKm ?? Math.min(fullKm * (1 - bike.reservePct / 100), s.iron ? IRON_MAX_GAP_KM : Infinity);
    const total = s.along[s.along.length - 1];
    const stations = (route.pois ?? []).filter((x) => x.kind === 'fuel').sort((a, b) => a.alongKm - b.alongKm);
    // roadside stations first, a detour only when there is none
    const within = (from: number, to: number, reach: number) => stations.filter((x) => x.alongKm > from && x.alongKm <= to && x.offKm <= reach);
    const nearest = (from: number, to: number) => [0.3, 1, 3].map((r) => within(from, to, r)[0]).find(Boolean) ?? null;
    const furthest = (from: number, to: number) => [0.3, 1, 3].map((r) => within(from, to, r).pop()).find(Boolean) ?? null;
    const limit = s.fromKm + planKm - s.usedKm; // as far as the plan lets this tank go
    const empty = s.fromKm + fullKm - s.usedKm;

    const out = stops.slice(0, idx);
    let warning: string | null = null;
    if (total <= limit) {
      say('Fuel stop skipped. This tank reaches the end.');
    } else {
      let next = nearest(cur.alongKm + 0.3, limit);
      if (!next) {
        next = nearest(cur.alongKm + 0.3, empty);
        if (next) warning = `Fuel is tight: ${next.name || 'the next station'} is into your reserve.`;
      }
      if (!next) {
        s.lastFuel = cur.alongKm;
        say('No other station within range. Fill up here.', true);
        return;
      }
      out.push({ ...next, sinceLastKm: Math.round(next.alongKm - s.fromKm + s.usedKm) });
      let last = next.alongKm;
      for (let guard = 0; guard < 50 && total - last > planKm; guard++) {
        const f = furthest(last + planKm * 0.5, last + planKm) ?? furthest(last + 5, last + planKm);
        if (!f) {
          warning ??= `No fuel station within range after km ${Math.round(last)}.`;
          break;
        }
        out.push({ ...f, sinceLastKm: Math.round(f.alongKm - last) });
        last = f.alongKm;
      }
      say(`Skipped. Next fuel in ${spokenDistance((next.alongKm - s.fromKm) * 1000)}${next.name ? `: ${next.name}` : ''}`);
    }
    o.current.setRoute({ ...route, fuel: { ...route.fuel, stops: out, warning } });
    // say() and the route are read from refs: nothing here goes stale
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Zoom in or out by `dz` levels. While the map follows, the rider's zoom
  // rides on top of the automatic one; after a drag it zooms the map itself.
  const zoomBy = useCallback((dz: number) => {
    const s = st.current;
    const m = o.current.map.current;
    if (s.following) s.zoomBias = Math.min(19 - s.zoomTo, Math.max(8 - s.zoomTo, s.zoomBias + dz));
    else if (m) m.setZoom(m.getZoom() + dz);
  }, []);

  // The compass button: north up, or the map turning with the bike.
  const toggleNorthUp = useCallback(() => {
    const s = st.current;
    s.northUp = !s.northUp;
    setNorthUp(s.northUp);
    try {
      localStorage.setItem('motonav.northUp', s.northUp ? '1' : '0');
    } catch {
      /* private mode: the choice lasts for this ride */
    }
  }, []);

  // The view button: normal -> rider -> flat. Kept for the next ride.
  const nextCamera = useCallback(() => {
    const s = st.current;
    s.camera = CAMERA_ORDER[(CAMERA_ORDER.indexOf(s.camera) + 1) % CAMERA_ORDER.length];
    s.following = true; // a new view is shown around the rider
    setFollowing(true);
    setCamera(s.camera);
    try {
      localStorage.setItem('motonav.camera', s.camera);
    } catch {
      /* private mode: the choice lasts for this ride */
    }
  }, []);

  // Back to the rider, at the view's own distance: a zoom the rider made
  // while looking around is dropped, so the rider's view is close again.
  const recenter = useCallback(() => {
    st.current.following = true;
    st.current.zoomBias = 0;
    setFollowing(true);
  }, []);
  const toggleMute = useCallback(() => {
    const s = st.current;
    s.muted = !s.muted;
    setMuted(s.muted);
    try {
      if (s.muted) speechSynthesis.cancel();
    } catch {
      /* no voice */
    }
  }, []);
  const nextSimSpeed = useCallback(() => {
    const s = st.current;
    s.simSpeed = SIM_SPEEDS[(SIM_SPEEDS.indexOf(s.simSpeed) + 1) % SIM_SPEEDS.length];
    setSimSpeed(s.simSpeed);
  }, []);

  return { view, start, stop, progress, following, recenter, muted, toggleMute, simSpeed, nextSimSpeed, testRide, zoomBy, skipFuel, camera, nextCamera, northUp, toggleNorthUp, say, pausedAt, pause, resume };
}
