'use client';

// The ride itself: follows the rider along the route, shows and speaks the
// next turn, warns of fuel stops and cameras, and finds a way back when the
// rider leaves the route.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import * as maplibregl from 'maplibre-gl';
import { thirst } from '../lib/bike';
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
};

export type RideView = {
  phase: 'riding' | 'rerouting' | 'arrived';
  // stage: 0 far, 1 early warning, 2 get ready, 3 turn now
  turn: { title: string; road: string; distM: number; sign: number; exit?: number; stage: number } | null;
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

const SIM_KMH = 80;
const SIM_SPEEDS = [1, 5, 20];

export function useRide(opts: {
  map: RefObject<maplibregl.Map | null>;
  route: RideRoute | null;
  setRoute: (r: any) => void;
  simulated: boolean;
  kinds: string[]; // stop kinds switched on, as on the map
  // weights, gravel and bike for a reroute
  settings: () => { weights: unknown; gravel: boolean; rough?: boolean; bike: { rangeKm: number; reservePct: number; fastRangeKm?: number | null; cursor?: string; brands?: string[] } };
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

  const st = useRef({
    active: false,
    sim: false, // a test ride played along the route, no GPS
    coords: [] as LonLat[],
    along: [0] as number[],
    steps: [] as Step[],
    fromKm: 0,
    said: new Map<number, number>(), // step number -> prompt stage already spoken
    told: new Set<string>(), // fuel and camera prompts already spoken
    lastFuel: -1, // alongKm of a fuel stop that cannot be skipped
    offCount: 0,
    offSince: 0,
    lastReroute: 0,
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
    camera: 'normal' as Camera,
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
  const sight = useRef<{ base: unknown; at: LonLat | null; dir: number }>({ base: undefined, at: null, dir: 0 });
  const clearSight = (m: maplibregl.Map, pos: LonLat | null, dir = 0) => {
    const c = sight.current;
    if (!m.getLayer(BUILDINGS)) return;
    if (c.base === undefined) c.base = m.getFilter(BUILDINGS) ?? null;
    if (!pos) {
      if (c.at) m.setFilter(BUILDINGS, c.base as maplibregl.FilterSpecification | null);
      c.at = null;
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
    const open = ['>', ['distance', line], SIGHT_WIDTH] as unknown as maplibregl.FilterSpecification;
    m.setFilter(BUILDINGS, (c.base ? ['all', c.base, open] : open) as maplibregl.FilterSpecification);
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
    if (!s.noNet) say('Recalculating', true);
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
          bike: { ...set.bike, usedKm: s.usedKm },
          ...(heading != null ? { heading } : {}),
        }),
      });
      const data = await res.json();
      if (!s.active) return;
      s.noNet = 0;
      if (res.ok && Array.isArray(data.coords)) {
        s.note = '';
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
      // Tank used: a kilometre at 140 counts for more than one at 90.
      const b = o.current.settings().bike;
      if (d < 1000) s.usedKm += (d / 1000) * thirst(b.rangeKm, b.fastRangeKm, s.sim ? 0 : (speedMs ?? 0) * 3.6);
    }
    speedMs ??= 0;
    // Time between fixes sets how long the map takes to glide to this one.
    s.fixEvery = s.lastFixAt ? Math.min(2000, Math.max(250, now - s.lastFixAt)) : 1000;
    s.lastFix = p;
    s.lastFixAt = now;
    // the bottom panel grows and shrinks with its lines: measured at every position
    s.barH = (document.querySelector('.ridebar') as HTMLElement | null)?.offsetHeight ?? 0;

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
      s.note = '';
      s.noNet = 0;
      s.told.delete('nonet');
      s.told.delete('offtrack');
    } else {
      s.offCount++;
      if (!s.offSince) s.offSince = now;
      // A track taken as drawn is never swapped for a road route: the rider
      // is pointed back to the line instead.
      const exact = route.exact === true;
      const away = s.offCount >= 3 && now - s.offSince > 4000;
      // Without a connection a new route cannot be had: ask again once a
      // minute, quietly, and meanwhile point the way back to the route.
      if (!exact && away && !s.rerouting) {
        if (navigator.onLine === false) s.noNet ||= 1;
        else if (now - s.lastReroute > (s.noNet ? 60000 : 12000)) void reroute(p, speedMs > 2 ? heading : null);
      }
      if (s.noNet || (exact && away)) {
        const back = snap(s.coords, s.along, p, s.fromKm, s.along[s.along.length - 1]);
        if (back) {
          const rel = ((bearing(p, back.point) - (heading ?? s.lastBearing) + 540) % 360) - 180;
          const side = Math.abs(rel) < 30 ? 'ahead' : Math.abs(rel) > 150 ? 'behind you' : rel > 0 ? 'to your right' : 'to your left';
          s.note = exact ? `The track is ${shownDistance(back.offM)} ${side}.` : `No connection. The route is ${shownDistance(back.offM)} ${side}.`;
          const key = exact ? 'offtrack' : 'nonet';
          if (!s.told.has(key)) {
            s.told.add(key);
            say(exact ? 'Off the track. Follow the map back to it.' : 'No connection. Follow the map back to the route.', true);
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
        ? { title: stepTitle(nx.step), road: stepRoad(nx.step), distM: nx.distM, sign: nx.step.sign, exit: nx.step.exit, stage: promptStage(nx.distM, speedMs) }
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
    if (process.env.NODE_ENV !== 'production') (window as unknown as { __motonavCursor?: LonLat }).__motonavCursor = now.pos;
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
    if (!s.following) return;
    s.zoom = first ? s.zoomTo : s.zoom + (s.zoomTo - s.zoom) * 0.03;
    // a change of view swings over in about a second instead of snapping
    const want = CAMERAS[s.camera];
    const k = first ? 1 : 0.07;
    s.lens.pitch += (want.pitch - s.lens.pitch) * k;
    s.lens.zoom += (want.zoom - s.lens.zoom) * k;
    s.lens.top += (want.top - s.lens.top) * k;
    m.jumpTo({
      center: now.pos,
      bearing: now.dir,
      pitch: s.lens.pitch,
      zoom: Math.min(22, Math.max(8, s.zoom + s.zoomBias + s.lens.zoom)),
      // The rider sits in the lower part of the map that can be seen, the road
      // ahead above. The panel at the bottom covers the map, so it is left out:
      // otherwise the bike ends up beside or under it.
      padding: { top: (m.getContainer().clientHeight - s.barH) * s.lens.top, bottom: s.barH, left: 0, right: 0 },
    });
  };

  // Stops the position feed; the screen keeps its last state.
  const finish = () => {
    const s = st.current;
    s.active = false;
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
      sim,
      fromKm: from?.alongKm ?? 0,
      simKm: from?.alongKm ?? 0,
      said: new Map(),
      told: new Set(),
      lastFuel: -1,
      offCount: 0,
      offSince: 0,
      lastReroute: 0,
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
      timer.current = setInterval(() => {
        const now = Date.now();
        if (s.paused) {
          last = now;
          return;
        }
        const kmh = SIM_KMH * s.simSpeed;
        s.simKm += (kmh * (now - last)) / 3.6e6;
        last = now;
        const at = pointAt(s.coords, s.along, s.simKm);
        onFix(at.point, kmh / 3.6, at.bearing, 5);
      }, 250);
    } else if (navigator.geolocation) {
      watch.current = navigator.geolocation.watchPosition(
        (pos) =>
          onFix(
            [pos.coords.longitude, pos.coords.latitude],
            pos.coords.speed != null && !Number.isNaN(pos.coords.speed) ? pos.coords.speed : null,
            pos.coords.heading != null && !Number.isNaN(pos.coords.heading) ? pos.coords.heading : null,
            pos.coords.accuracy ?? 30,
          ),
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
    if (o.current.map.current) clearSight(o.current.map.current, null);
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
    const fullKm = bike.rangeKm;
    const planKm = fullKm * (1 - bike.reservePct / 100);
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

  return { view, start, stop, progress, following, recenter, muted, toggleMute, simSpeed, nextSimSpeed, testRide, zoomBy, skipFuel, camera, nextCamera, say, pausedAt, pause, resume };
}
