'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Weights } from '@/lib/model';
import { HOME_ID, newId, trimCoords, type SavedPlace, type SavedRoute } from '@/lib/favorites';
import { exportGpx, gpxRefused, gpxWaypointNames, parseGpx, sliceKm, type GpxTrack } from '@/lib/gpx';
import { measure, snap, viaThrough } from '@/lib/nav';
import { useLayer } from '@/lib/useLayer';
import { offlineRide } from '@/lib/offline';
import { keepAsRidden, recordPoint } from '@/lib/rideLog';
import { useRide } from './useRide';
import { clearLocal } from './clearLocal';
import Crash, { type CrashFeed } from './Crash';
import Group from './Group';
import { inApp, rideApp } from '@/lib/native';
import { downloadMyData } from '@/lib/myData';
import { browserLang, clearLang, getLang, setLang, storedLang, subscribeLang, t, type Lang } from '@/lib/i18n';

// The screen is put together from the pieces under ./app: hooks for state and effects, components for what is drawn.
import type { Added, KeptChoices, LonLat, MapKind, Me, Naming, Place, Poi, Route, RouteSummary, Shun } from './app/types';
import { useRidden } from './app/useRidden';
import { FALLBACK_START, MAP_KINDS, onPhone, readStored, SHUN_DEFAULT, store, TRACK_PART_KM } from './app/util';
import { GROUPS, gpxStops, localizeRoute } from './app/kinds';
import { usePlaceSearch } from './app/usePlaceSearch';
import RideScreen from './app/RideScreen';
import ReplayBar from './app/ReplayBar';
import { countEvent } from './Beacon';
import { FlyBar, useFlyover } from './app/Flyover';
import PanelSummary from './app/PanelSummary';
import RouteNotes from './app/RouteNotes';
import Planner from './app/Planner';
import IronPanel from './app/IronPanel';
import BikePanel from './app/BikePanel';
import { useBikes } from './app/useBikes';
import FeedbackSheet, { useFeedback } from './app/FeedbackSheet';
import NamingDialog from './app/NamingDialog';
import GpxDialog, { type GpxAsk } from './app/GpxDialog';
import SavedSheet, { useTwice } from './app/SavedSheet';
import { useFavorites } from './app/useFavorites';
import { KeptRide, PlanActions, RecordRow } from './app/PanelFoot';
import { useRecording } from './app/useRecording';
import { useWeather } from './app/useWeather';
import { GROUND_PLAN, useMapLayers, useMapSetup, useViewAt } from './app/useMap';
import { useIronRide } from './app/useIronRide';
import { MapMenu, SideToggles, useMenu } from './app/MapControls';
import PoiCard from './app/PoiCard';
import TapMenu, { useTapPhotos } from './app/TapMenu';
import { usePanelHeights, useUpgradeCheck } from './app/useChrome';
import { useOffline } from './app/useOffline';
import { useKeptRide } from './app/useKeptRide';
import { useRoutePlan } from './app/useRoutePlan';

export default function App() {
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const requestNo = useRef(0);

  const [mode, setMode] = useState<'round' | 'ab'>('round');
  // An Iron Butt ride ('' = off): planned out and back on fast roads.
  const [iron, setIron] = useState('');
  // Start and finish at a fuel station (for the receipts), or from the door.
  const [ironStation, setIronStation] = useState<boolean>(() => readStored('motonav.ironStation', { on: true }).on);
  // Planned start, as the time input gives it ("HH:MM"); the stop times follow from it.
  const [ironStart, setIronStart] = useState<string>(() => readStored('motonav.ironStart', { at: '06:00' }).at);
  // When the ride leaves, for the boat times ("" = now), as datetime-local gives it.
  const [leaveAt, setLeaveAt] = useState('');
  const [ironShape, setIronShape] = useState<string>(() => readStored('motonav.ironShape', { is: 'best' }).is);
  const [start, setStart] = useState<LonLat | null>(null);
  const [startIsGps, setStartIsGps] = useState(false);
  const [startIsDefault, setStartIsDefault] = useState(false);
  const panelEl = useRef<HTMLElement>(null);
  const [end, setEnd] = useState<Place | null>(null);
  const [weights, setWeights] = useState<Weights>({ fast: 300, curvy: 700, scenery: 0, sights: 0 });
  const garage = useBikes();
  const { bike, brands, gravel, setGravel } = garage;
  // Rough forest tracks (grade 4 and 5) as well as gravel roads: off until the rider asks.
  const [rough, setRough] = useState<boolean>(() => readStored('motonav.rough', { on: false }).on === true);
  // Roads to avoid (on trial, admins). Closures reported by the road authorities are avoided unless switched off.
  const [shun, setShun] = useState<Shun>(() => ({ ...SHUN_DEFAULT, ...readStored('motonav.shun', SHUN_DEFAULT) }));
  const setShunKey = (key: keyof Shun, on: boolean) => {
    const next = { ...shun, [key]: on };
    setShun(next);
    store('motonav.shun', next);
  };
  // Curve notes on the ride (on trial, admins): switched on per device.
  // "Count as ridden" beside GPX (on trial, admins): on unless the rider switched it off.
  const [countRidden, setCountRidden] = useState<boolean>(() => readStored('motonav.gpxRidden', { on: true }).on !== false);
  const [curvesOn, setCurvesOn] = useState<boolean>(() => readStored('motonav.curves', { on: false }).on === true);
  const [show, setShow] = useState<string[]>(() => readStored('motonav.show', ['fuel', 'fire', 'sights', 'camera']));
  const [poi, setPoi] = useState<Poi | null>(null);
  // Roads coloured by scenery score: for judging and tuning the scoring.
  const [sceneryLayer, setSceneryLayer] = useState<boolean>(() => readStored('motonav.sceneryLayer', { on: false }).on);
  const [targetBy, setTargetBy] = useState<'hours' | 'km'>('hours');
  const [hours, setHours] = useState(4);
  const [km, setKm] = useState(350);
  const [seed, setSeed] = useState(0);
  // Set by the Another loop button: the plan asked for then avoids the loops shown before (useRoutePlan).
  const anotherTap = useRef(false);
  const [route, setRouteRaw] = useState<Route | null>(null);
  // every route that reaches the screen shows its sights' names in the rider's language
  const setRoute = useCallback((r: Route | null) => setRouteRaw(localizeRoute(r, getLang())), []);
  const [busy, setBusy] = useState(false);
  // why the last plan failed: what the panel offers next (try again, sign in, the rides kept on the phone)
  const [planFailed, setPlanFailed] = useState<'' | 'retry' | 'offline' | 'signin'>('');
  const [retryNo, setRetryNo] = useState(0); // bumped by Try again: plans the same ride once more
  const [message, setMessage] = useState('');
  const [tapped, setTapped] = useState<LonLat | null>(null);
  const tappedPhotos = useTapPhotos(tapped);
  const [query, setQuery] = useState('');
  const places = usePlaceSearch(query, start);
  // Route points: places the ride must pass, in this order.
  const [points, setPoints] = useState<Place[]>([]);
  const [pointQuery, setPointQuery] = useState('');
  const pointPlaces = usePlaceSearch(pointQuery, start);
  const addPoint = (p: Place) => {
    setPoints((list) => (list.length >= 10 || list.some((x) => x.point[0] === p.point[0] && x.point[1] === p.point[1]) ? list : [...list, p]));
    setPointQuery('');
  };
  // Saved routes and places live on the server (moved up here: home is one of the places).
  const { savedRoutes, savedPlaces, signedOut, savedError, applyFavorites, favRequest, postFavorite, gpxOfSaved, deleteRoute, deletePlace } = useFavorites({ setMessage });
  // Home: the saved place with id HOME_ID, shared by phone and PC. The start when the phone gives no
  // location, and always on a computer, whose browser only guesses the location from the internet provider.
  const home: SavedPlace | null = savedPlaces.find((x) => x.id === HOME_ID) ?? null;
  const homeRef = useRef(home);
  const [startName, setStartName] = useState(''); // a start chosen by name in Change
  const [startPicked, setStartPicked] = useState(false); // the rider chose the start: nothing moves it by itself
  const [editStart, setEditStart] = useState(false);
  const [startQuery, setStartQuery] = useState('');
  const startPlaces = usePlaceSearch(editStart ? startQuery : '', start);
  const [open, setOpen] = useState(true);
  const { menu, setMenu, menuEl, menuBtn } = useMenu();
  const [groupOpen, setGroupOpen] = useState(false); // the Friends and group ride screen
  const { upgraded, setUpgraded } = useUpgradeCheck();
  usePanelHeights(panelEl);
  const [showSaved, setShowSaved] = useState(false);
  // Rides kept on this phone for riding without a network, and the map download in progress for a new one.
  const { offlineList, download, downloadStop, keepOffline: keepRideOffline, dropOffline } = useOffline({ setMessage });
  const [naming, setNaming] = useState<Naming | null>(null);
  // Choices of the saved route on screen. While they are unchanged the saved
  // line stays; any change calculates a fresh route.
  const pinnedKey = useRef('');

  // Stops the rider added. They are routed into `baseRoute`, the route as it
  // was planned without them, so removing one gives that route back.
  const [added, setAdded] = useState<Added[]>([]);
  const baseRoute = useRef<Route | null>(null);
  // The loops one plan found, best first: the shown one is among them while it is not changed
  // (an added stop makes it another route). Picked with the 1-2-3 buttons or a tap on the map.
  const [choices, setChoices] = useState<Route[]>([]);
  const pickChoice = (n: number) => {
    const r = choices[n];
    if (!r) return;
    baseRoute.current = r;
    setAdded([]);
    setRoute(r);
  };

  // --- the ride ---
  // Crash detection (on trial, admins): switched on per device; the ride's positions reach it through crashFeed.
  const crashFeed = useRef<CrashFeed>(() => {});
  const [crashOn, setCrashOn] = useState<boolean>(() => readStored('motonav.crash', { on: false }).on);
  const [crashTest, setCrashTest] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  // what is asked of the server about roads to avoid: admins only, while it is on trial
  const shunAsked = me?.admin ? shun : undefined;
  const shunKey = JSON.stringify(shunAsked ?? null);
  const settingsRef = useRef({ weights, gravel, rough, bike, brands, shun: shunAsked });
  settingsRef.current = { weights, gravel, rough, bike, brands, shun: shunAsked };
  const curvesOnRef = useRef(false);
  curvesOnRef.current = curvesOn && !!me?.admin;
  const ride = useRide({
    map,
    route,
    setRoute: (r: Route) => {
      baseRoute.current = r;
      setRoute(r);
    },
    // On a computer starting from home there is no real position to follow, so the
    // ride is played along the route instead.
    simulated: !!home && !!start && start[0] === home.point[0] && start[1] === home.point[1] && !onPhone(),
    onPoint: (p, v, ele, acc, at) => {
      crashFeed.current(p[0], p[1], v);
      recordPoint(p, v, ele, acc, at);
    },
    kinds: GROUPS.filter((g) => show.includes(g.key)).flatMap((g) => g.kinds),
    curves: () => curvesOnRef.current,
    settings: () => {
      const s = settingsRef.current;
      return { weights: s.weights, gravel: s.gravel, rough: s.gravel && s.rough, ...(s.shun ? { shun: s.shun } : {}), bike: { rangeKm: s.bike.rangeKm, fastRangeKm: s.bike.fastRangeKm, reservePct: s.bike.reservePct, cursor: s.bike.cursor, brands: s.brands } };
    },
  });
  const riding = !!ride.view;

  // --- Iron Butt on the road: the clock, the next receipt stop, alarms and the ride log ---
  const { ironLog, saveLog, logging, setLogging, logStop, exportLog, ironNow, pausedMin, ironStoppedMin } = useIronRide({ route, ride, riding });
  const ridingRef = useRef(false);
  ridingRef.current = riding;
  // While riding, a stop's card closes by itself: no hand needed.
  useEffect(() => {
    if (!riding || !poi) return;
    const t = setTimeout(() => setPoi(null), 12000);
    return () => clearTimeout(t);
  }, [riding, poi]);

  // --- current location ---
  const viewAt = useViewAt();
  // The start: on a phone its location, home when it gives none; on a computer home first.
  // preferGps: the rider asked for "my location", so home does not come first.
  const findStart = useCallback((preferGps: boolean) => {
    const h = homeRef.current;
    const fromHome = (text: string) => {
      if (!h) return;
      setStart(h.point);
      setStartIsGps(false);
      setStartIsDefault(false);
      setStartName('');
      setMessage(text);
      if (!viewAt.current) map.current?.flyTo({ center: h.point, zoom: Math.max(map.current.getZoom(), 10) });
    };
    const noLocation = (text: string) => {
      if (h) return fromHome(t('No location from this device: starting from home. Tap Change to start elsewhere.'));
      setMessage(text);
      setStart((s) => {
        if (!s) setStartIsDefault(true);
        return s ?? FALLBACK_START;
      });
    };
    if (h && !preferGps && !onPhone()) return fromHome('');
    if (!navigator.geolocation) return noLocation(t('This browser gives no location. Tap the map to set the start.'));
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const p: LonLat = [pos.coords.longitude, pos.coords.latitude];
        setStart(p);
        setStartIsGps(true);
        setStartIsDefault(false);
        setStartName('');
        setMessage('');
        if (!viewAt.current) map.current?.flyTo({ center: p, zoom: Math.max(map.current.getZoom(), 10) });
      },
      () => noLocation(t('Location is off or blocked. Tap the map to set the start.')),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }, []);
  const locate = useCallback(() => findStart(false), [findStart]);
  // Home arrives with the saved list, after the first look for a location: a start nobody chose
  // moves to it on a computer, and on a phone that gave no location.
  const homeKey = home ? home.point.join(',') : '';
  useEffect(() => {
    homeRef.current = home;
    if (home && !startPicked && (!onPhone() || !startIsGps)) findStart(false);
    // only when home itself changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeKey]);

  // --- map ---
  const mapReady = useMapSetup({ mapEl, map, panelEl, viewAt, ridingRef, locate, setTapped, setPoi, start, end, mode });
  // true heights on the ride, taller ones while planning (GROUND_PLAN)
  useEffect(() => {
    const m = map.current;
    if (m && mapReady && m.getTerrain()) m.setTerrain({ source: 'ground', exaggeration: riding ? 1 : GROUND_PLAN });
  }, [riding, mapReady]);
  const fly = useFlyover(map, (route?.coords as [number, number][] | undefined) ?? null);

  // --- route calculation, on every change ---
  const { longPlan, planStop } = useRoutePlan({
    start,
    points,
    mode,
    end,
    weights,
    gravel,
    rough,
    targetBy,
    hours,
    km,
    seed,
    iron,
    ironStation,
    ironShape,
    shunAsked,
    shunKey,
    bike,
    brands,
    retryNo,
    pinnedKey,
    requestNo,
    anotherTap,
    baseRoute,
    setPlanFailed,
    setRoute,
    setChoices,
    setBusy,
    setMessage,
    setAdded,
  });

  // --- weather along the planned route, and on the road ahead while riding ---
  const { weather, rain, soft, ahead, wxOpen, setWxOpen } = useWeather({ route, riding, leaveAt, ride });

  // Stops and track plans: a newer one cancels the one still running, so the server stops working on
  // an answer nobody will read; and none waits more than two minutes.
  const sideJob = useRef<AbortController | null>(null);
  const sideSignal = () => {
    sideJob.current?.abort();
    sideJob.current = new AbortController();
    return AbortSignal.any([sideJob.current.signal, AbortSignal.timeout(120000)]);
  };
  // Route through the given stops, keeping the planned route's shape.
  const applyStops = async (list: Added[]) => {
    const base = baseRoute.current;
    if (!base || !start) return;
    requestNo.current++; // drop any calculation still in flight
    if (!list.length) {
      setAdded([]);
      setRoute(base);
      setMessage('');
      return;
    }
    const along = measure(base.coords);
    // the route points stay stops of the route, beside what is added now
    const fixed: Added[] = iron ? [] : points.map((p) => ({ name: p.name, kind: 'place', lon: p.point[0], lat: p.point[1] }));
    const pass = [...fixed, ...list]
      .map((s) => {
        const hit = snap(base.coords, along, [s.lon, s.lat], 0, Infinity);
        return { s, point: [s.lon, s.lat] as LonLat, km: hit?.alongKm ?? 0, offKm: (hit?.offM ?? 0) / 1000 };
      })
      .sort((a, b) => a.km - b.km);
    const no = requestNo.current;
    setBusy(true);
    try {
      const res = await fetch('/api/route', {
        method: 'POST',
        signal: sideSignal(),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          start,
          end: end?.point,
          weights,
          gravel,
          rough: gravel && rough,
          ...(shunAsked ? { shun: shunAsked } : {}),
          bike: { rangeKm: bike.rangeKm, fastRangeKm: bike.fastRangeKm, reservePct: bike.reservePct, brands },
          via: viaThrough(base.coords, pass, 28),
          stops: pass.map((x) => x.s),
        }),
      });
      const data = await res.json();
      if (no !== requestNo.current) return;
      if (!res.ok) setMessage(data.error ?? t('Could not route through that stop'));
      else {
        setAdded(pass.map((x) => x.s).filter((x) => x.kind !== 'place'));
        setRoute(data);
        setMessage('');
      }
    } catch {
      if (no === requestNo.current) setMessage(t('Could not reach the route server'));
    } finally {
      if (no === requestNo.current) setBusy(false);
    }
  };
  const isAdded = (x: { lon: number; lat: number }) => added.some((s) => s.lon === x.lon && s.lat === x.lat);

  const toggleShow = (key: string) => {
    const next = show.includes(key) ? show.filter((k) => k !== key) : [...show, key];
    setShow(next);
    store('motonav.show', next);
  };


  // --- the rider's account ---
  // An answer of 401 means the session ran out: off to sign in again. No
  // answer at all means no network, and the ride on the phone still works.
  // Road reports: the ones on the route always; with the switch on, also everything on screen.
  const [roadReports, setRoadReports] = useState<boolean>(() => readStored('motonav.roadReports', { on: true }).on);

  // --- language (lib/i18n.ts) ---
  // Only admins get a choice until the translations have been read: for
  // everyone else the app stays English.
  const lang = useSyncExternalStore(subscribeLang, getLang, () => 'en' as Lang);
  // a new language renames the sights of the route on screen
  useEffect(() => setRouteRaw((r) => localizeRoute(r, lang)), [lang]);

  // In the Android app the ride also runs as a service, so the group position and crash detection
  // go on with the screen locked. (On trial: admins.) The texts go with it, in the rider's language.
  const appCrash = crashOn && !!me?.admin && !!me?.signedIn;
  useEffect(() => {
    if (!inApp() || !me?.admin) return;
    if (!riding) return void rideApp('stop');
    void rideApp('start', {
      crash: appCrash,
      texts: {
        lang,
        rideTitle: t('MotoNav ride'),
        ride: t('Navigation is on.'),
        rideCrash: t('Navigation and crash detection are on.'),
        ask: t('Did you fall?'),
        askBody: t('When the count reaches zero, your group ride and your emergency contact are told where you are.'),
        askSpoken: t('Did you fall? Tap the screen if you are OK.'),
        askAgain: t('Tap the screen if you are OK.'),
        telling: t('Telling your group and your emergency contact.'),
        toldTitle: t('Help has been told'),
        toldBody: t('Your group ride and your emergency contact know where you are. MotoNav has not called the rescue service: call 112 if you need it.'),
        ok: t('I am OK'),
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [riding, appCrash, me?.admin, lang]);
  useEffect(() => {
    if (!me) return;
    if (!me.admin) clearLang();
    else if (!storedLang()) setLang(browserLang());
  }, [me]);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  // --- aerial photos instead of the drawn map ---
  // Estonia's come straight from the Land Board's open tiles; Finland's pass
  // through our server, which holds the Land Survey's key (only when it has one).
  // The photos go under the map's borders and names, so those stay readable.
  // What the map is drawn from: the map or aerial photos. One button
  // switches. The land's shape is on in both.
  const [mapKind, setMapKind] = useState<MapKind>(() => {
    const kind = readStored('motonav.mapKind', { kind: '' }).kind;
    if (MAP_KINDS.includes(kind as MapKind)) return kind as MapKind;
    return readStored('motonav.sat', { on: false }).on === true ? 'sat' : 'map'; // the switch this button replaced
  });
  const sat = mapKind === 'sat';
  // Buildings from the map data, drawn as blocks: off when they get in the
  // way, as over aerial photos, where they sit beside the real roofs.
  const [buildings, setBuildings] = useState<boolean>(() => readStored('motonav.buildings', { on: true }).on !== false);
  const satFi = me?.satFi === true;
  const satDk = me?.satDk === true;
  const nextMapKind = () => {
    const kind = MAP_KINDS[(MAP_KINDS.indexOf(mapKind) + 1) % MAP_KINDS.length];
    setMapKind(kind);
    store('motonav.mapKind', { kind });
    if (!riding) setMessage(kind === 'sat' ? (satFi ? t('Aerial photos (Finland, Estonia, Spain and Portugal)') : t('Aerial photos (Estonia, Spain and Portugal)')) : t('Map'));
  };
  const signIn = () => {
    location.href = `/api/auth/login?next=${encodeURIComponent(location.pathname + location.search)}`;
  };
  useEffect(() => {
    fetch('/api/me')
      .then(async (res) => {
        if (res.status === 401) signIn();
        else if (res.ok) setMe(await res.json());
      })
      .catch(() => {});
  }, []);
  const signOut = async () => {
    try {
      const res = await fetch('/api/auth/logout', { method: 'POST' });
      const to = (await res.json()).url ?? '/';
      await clearLocal();
      location.href = to;
    } catch {
      setMessage(t('Could not sign out: no connection'));
    }
  };

  // --- a copy of the rider's data: what the server holds, plus what this phone keeps ---
  const downloadData = async () => {
    const out = await downloadMyData();
    if (out === 'signin') signIn();
    else if (out !== 'ok') setMessage(out.error);
  };

  // --- feedback: a bug or a wish, sent to the people who run MotoNav ---
  const { feedback, setFeedback, sendFeedback } = useFeedback({
    page: () => (ridingRef.current ? 'riding' : iron ? 'planning, Iron Butt' : `planning, ${mode === 'ab' ? 'A to B' : 'round trip'}`),
    signIn,
  });
  // sheets over the app close with the phone's Back button and with Escape
  // (they also keep Tab inside and give the focus back on close; the Friends sheet does this in Group.tsx)
  const feedbackRef = useLayer(!!feedback, () => setFeedback(null));
  const savedRef = useLayer(showSaved, () => setShowSaved(false));
  const namingRef = useLayer<HTMLFormElement>(!!naming, () => setNaming(null));
  // GPX with "Count as ridden" (on trial, admins): asked in a dialog, from the planner and from Saved
  const [gpxAsk, setGpxAsk] = useState<GpxAsk | null>(null);
  const gpxRef = useLayer<HTMLFormElement>(!!gpxAsk, () => setGpxAsk(null));
  const keepRidden = (name: string, coords: LonLat[], km: number, hours: number) =>
    void keepAsRidden(name, coords, km, hours).then((ok) => {
      if (ok) loadRecordings();
      else setMessage(t('The GPX was made, but the route could not be kept as ridden.'));
    });
  const takeSavedGpx = async (summary: RouteSummary) => {
    if (!me?.admin) return gpxOfSaved(summary);
    const r = await favRequest<SavedRoute>(`/api/favorites?route=${summary.id}`);
    if (!r) return;
    setGpxAsk({
      name: r.name,
      make: (counted) => {
        exportGpx(r.name, r.route.coords);
        if (counted) keepRidden(r.name, r.route.coords, r.route.km, r.route.hours);
      },
    });
  };

  // --- favourites live on the server, shared by phone, PC and the MCP ---

  const openSaved = async () => {
    setShowSaved(true);
    loadRecordings();
    applyFavorites(await favRequest('/api/favorites')); // routes saved elsewhere show up
  };

  const confirmNaming = async () => {
    if (!naming) return;
    const name = naming.name.trim().slice(0, 60) || t('Unnamed');
    setNaming(null);
    if (naming.kind === 'place' && naming.point) {
      applyFavorites(await postFavorite('place', { id: newId(), name, detail: naming.detail ?? '', point: naming.point }));
    } else if (naming.kind === 'route' && route && start) {
      const item: SavedRoute = {
        id: newId(),
        name,
        savedAt: new Date().toISOString(),
        mode,
        start,
        end: mode === 'ab' ? end : null,
        weights,
        gravel,
        targetBy,
        hours,
        km,
        seed,
        route: {
          coords: trimCoords(route.coords),
          km: route.km,
          hours: route.hours,
          repeatedKm: route.repeatedKm,
          bbox: route.bbox,
          roads: route.roads,
          steps: route.steps,
          ...(route.limits?.length ? { limits: route.limits } : {}),
          // the fuel plan, the places along it and the rider's own stops come back with the route
          ...(route.fuel ? { fuel: route.fuel } : {}),
          ...(route.pois?.length ? { pois: route.pois } : {}),
          ...(route.stops?.length ? { stops: route.stops } : {}),
          ...(route.scenery != null ? { scenery: route.scenery } : {}),
          ...(route.ironbutt ? { ironbutt: route.ironbutt } : {}),
          ...(route.exact ? { exact: true } : {}),
          ...(route.imported || route.followedPct != null ? { imported: true } : {}),
        },
      };
      applyFavorites(await postFavorite('route', item));
    }
  };

  // What a route is called until the rider names it.
  const routeName = (r: { km: number }) =>
    mode === 'ab' ? t('To {name}', { name: end?.name ?? t('destination') }) : iron ? `${Math.round(r.km)} km Iron Butt` : t('{km} km loop', { km: Math.round(r.km) });
  // Keep the route on screen on this phone, with the map along it.
  const keepOffline = async () => {
    if (!route || !start) return;
    await keepRideOffline(route, routeName(route), { mode, start, end: mode === 'ab' ? end : null, weights, gravel, targetBy, hours, km, seed, iron });
  };
  // Puts a kept route on screen with the choices it was planned from.
  const showKept = (choices: Record<string, unknown>, r: Route) => {
    const c = choices as KeptChoices;
    const savedIron = typeof c.iron === 'string' ? c.iron : '';
    pinnedKey.current = JSON.stringify([c.mode, c.start, c.end?.point ?? null, c.weights, c.gravel, c.targetBy, c.hours, c.km, c.seed, savedIron, ironStation, ironShape]);
    setIron(savedIron);
    requestNo.current++; // drop any calculation still in flight
    setBusy(false);
    setMode(c.mode);
    setStart(c.start);
    setStartIsGps(false);
    setStartIsDefault(false);
    setEnd(c.end);
    setPoints([]);
    setWeights(c.weights);
    setGravel(c.gravel);
    setTargetBy(c.targetBy);
    setHours(c.hours);
    setKm(c.km);
    setSeed(c.seed);
    baseRoute.current = r;
    setAdded([]);
    setRoute(r);
  };
  const openOffline = async (id: string) => {
    const kept = await offlineRide(id).catch(() => undefined);
    if (!kept) return;
    showKept(kept.choices, kept.route as Route);
    setMessage(t('On this phone: {name}', { name: kept.name }));
    setShowSaved(false);
  };

  // --- a ride stopped for later ---
  const rideLine = (r: Route) => ({
    name: routeName(r),
    km: r.km,
    route: r,
    choices: { mode, start, end: mode === 'ab' ? end : null, weights, gravel, targetBy, hours, km, seed, iron },
  });
  const { keptRideState, setKeptRideState, stopAsk, setStopAsk, saveForLater, endRide, continueRide } = useKeptRide({ ride, riding, route, baseRoute, rideLine, showKept, setMessage });
  // The phone's Back button on the ride screen: never straight out of the app mid-ride.
  // Back asks "Stop here?" (Done once arrived); Back again answers Keep riding.
  // Two layers that take turns, so the history always holds exactly one entry for the ride.
  useLayer(riding && !stopAsk, () => (ride.view?.phase === 'arrived' ? ride.stop() : setStopAsk(true)));
  useLayer(riding && stopAsk, () => setStopAsk(false));

  // --- recording a ride, and playing it back ---
  const rec = useRecording({ map, riding, ridingRef, route, routeName, testRide: ride.testRide, setMessage, setShowSaved });
  const { recordings, loadRecordings, replay, replayNow, openRecording, closeReplay, gpxOfRecording, deleteRecording, countRecording } = rec;
  // the rider's own ridden roads: a map layer by times ridden, and new road per recorded ride
  const { riddenOn, setRiddenOn, ridden } = useRidden({ map, mapReady, recordings: recordings.filter((r) => r.sent && r.counted !== false), known: !!me?.admin }); // on trial, admins only

  // --- imported GPX tracks ---
  // The file's tracks are listed in Saved; picking one makes a route that
  // follows it, 600 km at a time (TRACK_PART_KM), with "Next part" for the rest.
  const [tracks, setTracks] = useState<GpxTrack[]>([]);
  const [trackNote, setTrackNote] = useState('');
  const [following, setFollowing] = useState<{ track: GpxTrack; fromKm: number } | null>(null);
  // Ride the file's line as drawn, not the roads nearest to it.
  const [asDrawn, setAsDrawn] = useState<boolean>(() => readStored('motonav.asDrawn', { on: false }).on === true);
  // An imported track can leave the tarmac: said when the bike in use is not set for gravel.
  const unsuited = () => (bike.gravel ? '' : ` ${t('Check the surface first: {bike} is not set as a gravel bike, and an imported track can run on gravel and rough ground.', { bike: bike.name })}`);
  const importGpx = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 40e6) return setMessage(t('That file is too large (over 40 MB)'));
    const text = await file.text();
    const refused = gpxRefused(text, file.name);
    if (refused) {
      setTracks([]);
      return setTrackNote(t(refused));
    }
    const found = parseGpx(text, file.name);
    setTracks(found);
    // Said in the Saved panel itself: the message line is hidden behind it.
    const said = found.length ? [] : gpxWaypointNames(text);
    setTrackNote(found.length ? '' : t('{file} has no track to follow.', { file: file.name }) + (said.length ? ` ${t('It only says: {text}', { text: said.join('; ') })}` : ''));
  };
  const followTrack = async (track: GpxTrack, fromKm: number) => {
    const part = sliceKm(track.coords, fromKm, fromKm + TRACK_PART_KM);
    if (part.length < 2) return;
    // a point every 30 m or so is plenty to hold the line
    const step = Math.max(1, Math.ceil(part.length / 20000));
    const line = part.filter((_, n) => n % step === 0 || n === part.length - 1);
    requestNo.current++;
    const no = requestNo.current;
    setShowSaved(false);
    setBusy(true);
    setMessage(t('Following {name}…', { name: track.name }));
    try {
      const res = await fetch('/api/route', {
        method: 'POST',
        signal: sideSignal(),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track: line, exact: asDrawn, rough: gravel && rough, bike: { rangeKm: bike.rangeKm, fastRangeKm: bike.fastRangeKm, reservePct: bike.reservePct, brands } }),
      });
      const data = await res.json();
      if (no !== requestNo.current) return;
      if (res.status === 401) {
        // the session ran out: said in place with a sign-in button, as for a plan; the track stays loaded
        setMessage(t('Your session has ended. Sign in again to plan.'));
        setPlanFailed('signin');
        return;
      }
      if (!res.ok) {
        setMessage(data.error ?? t('Could not follow that track'));
        return;
      }
      const endPlace = { name: track.name, detail: t('End of the imported track'), point: line[line.length - 1] };
      pinnedKey.current = JSON.stringify([
        'ab', line[0], endPlace.point, weights, gravel, targetBy, hours, km, seed, '', ironStation, ironShape,
      ]);
      setIron('');
      setMode('ab');
      setStart(line[0]);
      setStartIsGps(false);
      setStartIsDefault(false);
      setEnd(endPlace);
      setPoints([]);
      baseRoute.current = data;
      setAdded([]);
      setRoute(data);
      setFollowing({ track, fromKm });
      const toKm = Math.min(track.km, fromKm + TRACK_PART_KM);
      setMessage(
        `${track.name}${track.km > TRACK_PART_KM ? t(', km {from} to {to} of {all}', { from: Math.round(fromKm), to: Math.round(toKm), all: Math.round(track.km) }) : ''}: ${
          data.exact
            ? t('the track as drawn. No turns are called, and the time is counted at 40 km/h.')
            : t('the roads follow {pct} % of the track. The dashed line is the track itself.', { pct: data.followedPct ?? 100 })
        }${unsuited()}`,
      );
    } catch {
      if (no === requestNo.current) setMessage(t('Could not reach the route server'));
    } finally {
      if (no === requestNo.current) setBusy(false);
    }
  };
  // --- the map's layers, kept in step with what is on screen ---
  const { sceneryHint, reportCredit } = useMapLayers({
    map,
    mapReady,
    panelEl,
    viewAt,
    ridingRef,
    route,
    weather,
    rain,
    riding,
    open,
    show,
    sceneryLayer,
    roadReports,
    admin: me?.admin,
    buildings,
    sat,
    satFi,
    satDk,
    following,
    choices,
    pickChoice,
  });
  // any other route on screen: the track line goes
  useEffect(() => {
    if (following && route && route.followedPct == null) setFollowing(null);
  }, [route, following]);

  const openRoute = async (summary: RouteSummary) => {
    const r = await favRequest<SavedRoute>(`/api/favorites?route=${summary.id}`);
    if (!r) return;
    // an Iron Butt ride comes back with its plan; nothing is recalculated
    const savedIron = r.route.ironbutt?.id ?? '';
    pinnedKey.current = JSON.stringify([r.mode, r.start, r.end?.point ?? null, r.weights, r.gravel, r.targetBy, r.hours, r.km, r.seed, savedIron, ironStation, ironShape]);
    setIron(savedIron);
    requestNo.current++; // drop any calculation still in flight
    setBusy(false);
    setMode(r.mode);
    setStart(r.start);
    setStartIsGps(false);
    setStartIsDefault(false);
    setEnd(r.end);
    setPoints([]);
    setWeights(r.weights);
    setGravel(r.gravel);
    setTargetBy(r.targetBy);
    setHours(r.hours);
    setKm(r.km);
    setSeed(r.seed);
    baseRoute.current = r.route;
    setAdded([]);
    setRoute(r.route);
    setMessage((r.route.exact ? t('Saved route: {name}, the track as drawn.', { name: r.name }) : t('Saved route: {name}.', { name: r.name })) + (r.route.imported ? unsuited() : '') + (!(r.route as Route).fuel && !r.route.imported ? ` ${t('It was saved without a fuel plan: there will be no fuel prompts, so watch the fuel yourself.')}` : ''));
    setShowSaved(false);
  };

  const { sureDel, twice } = useTwice();

  const pickDestination = (p: Place) => {
    setEnd(p);
    setMode('ab');
    setQuery('');
  };
  // A start the rider picked (a tap on the map, a saved place): not the GPS position.
  const startAt = (p: LonLat) => {
    setStart(p);
    setStartIsGps(false);
    setStartIsDefault(false);
    setStartName('');
    setStartPicked(true);
  };
  // Change: a start found by name, the device's location, or home.
  const pickStart = (p: Place) => {
    startAt(p.point);
    setStartName(p.name);
    setEditStart(false);
    setStartQuery('');
  };
  const startFrom = (where: 'location' | 'home') => {
    setEditStart(false);
    setStartQuery('');
    if (where === 'location') {
      setStartPicked(false);
      findStart(true);
    } else if (home) {
      startAt(home.point);
      setMessage('');
    }
  };
  // Home is kept as a saved place with a fixed id: setting it again replaces it.
  const setHomeAt = async (p: Place) => {
    const out = await postFavorite('place', { id: HOME_ID, name: p.name, detail: p.detail, point: p.point });
    if (!out) return;
    applyFavorites(out);
    setMessage(t('Home set: {name}', { name: p.name }));
  };
  // Ride home: from where the rider is now to home, as an A to B ride.
  const rideHome = () => {
    if (!home) return;
    if (startPicked || (start && start[0] === home.point[0] && start[1] === home.point[1])) {
      setStartPicked(false);
      findStart(true);
    }
    pickDestination({ name: home.name, detail: home.detail, point: home.point });
  };

  return (
    <div className="shell">
      <div ref={mapEl} className="map" />

      <SideToggles
        riding={riding}
        mapKind={mapKind}
        nextMapKind={nextMapKind}
        show={show}
        toggleShow={toggleShow}
        sceneryLayer={sceneryLayer}
        setSceneryLayer={setSceneryLayer}
        sceneryHint={sceneryHint}
        reportCredit={reportCredit}
        riddenOn={riddenOn}
        setRiddenOn={setRiddenOn}
        riddenAllowed={!!me?.admin}
      />

      {ride.view && (
        <RideScreen
          ride={ride}
          route={route}
          poi={poi}
          setPoi={setPoi}
          admin={!!me?.admin}
          curvesOn={curvesOn}
          setCurvesOn={setCurvesOn}
          ironNow={ironNow}
          ironStoppedMin={ironStoppedMin}
          ahead={ahead}
          logging={logging}
          setLogging={setLogging}
          logStop={logStop}
          ironLogCount={ironLog.length}
          pausedMin={pausedMin}
          stopAsk={stopAsk}
          setStopAsk={setStopAsk}
          saveForLater={saveForLater}
          endRide={endRide}
        />
      )}

      <MapMenu
        riding={riding}
        menu={menu}
        setMenu={setMenu}
        menuEl={menuEl}
        menuBtn={menuBtn}
        mapKind={mapKind}
        nextMapKind={nextMapKind}
        locate={() => startFrom('location')} // the button asks for the device's location, home or not
        openSaved={openSaved}
        me={me}
        setGroupOpen={setGroupOpen}
        roadReports={roadReports}
        setRoadReports={setRoadReports}
        crashOn={crashOn}
        setCrashOn={setCrashOn}
        setMessage={setMessage}
        setCrashTest={setCrashTest}
        setFeedback={setFeedback}
        buildings={buildings}
        setBuildings={setBuildings}
        lang={lang}
        signOut={signOut}
      />

      {poi && (
        <PoiCard
          poi={poi}
          riding={riding}
          rideView={ride.view}
          route={route}
          added={added}
          isAdded={isAdded}
          applyStops={applyStops}
          setPoi={setPoi}
          setNaming={setNaming}
          pickDestination={pickDestination}
        />
      )}

      {upgraded && !riding && (
        <div className="upgraded" role="status">
          <span>{upgraded === 'reload' ? t('MotoNav was upgraded. Reload to get the new version.') : t('MotoNav was upgraded since your last visit.')}</span>
          {upgraded === 'reload' ? (
            <button className="link" onClick={() => location.reload()}>
              {t('Reload')}
            </button>
          ) : (
            <button className="link" onClick={() => setUpgraded('')}>
              {t('OK')}
            </button>
          )}
        </div>
      )}
      {/* on trial: admins only (groupOpen in lib/group.ts decides on the server) */}
      {me?.admin && me.signedIn && (
        <Group<Route>
          map={map}
          mapReady={mapReady}
          riding={riding}
          open={groupOpen}
          onOpen={() => setGroupOpen(true)}
          onClose={() => setGroupOpen(false)}
          route={route}
          onRoute={(r) => {
            // Opened the way a saved route is: start, end and the key are set with it, so the next GPS fix
            // or a touched slider does not plan the joiner's own ride over the leader's line.
            const line = r.coords;
            const endPlace = { name: t('Group ride'), detail: t('End of the group ride'), point: line[line.length - 1] };
            pinnedKey.current = JSON.stringify(['ab', line[0], endPlace.point, weights, gravel, targetBy, hours, km, seed, '', ironStation, ironShape]);
            requestNo.current++; // drop any calculation still in flight
            setBusy(false);
            setIron('');
            setMode('ab');
            setStart(line[0]);
            setStartIsGps(false);
            setStartIsDefault(false);
            setEnd(endPlace);
            setPoints([]);
            baseRoute.current = r;
            setAdded([]);
            setRoute(r);
          }}
          flash={setMessage}
          say={ride.say}
          line={route?.coords ?? null}
        />
      )}
      {me?.admin && me.signedIn && <Crash on={crashOn} riding={riding} feed={crashFeed} say={ride.say} test={crashTest} onTestDone={() => setCrashTest(false)} />}
      {!riding && !tapped && !feedback && (
        <button className="feedback-fab" onClick={() => setFeedback({ kind: 'bug', text: '', sent: '' })} aria-label={t('Feedback: report a bug or ask for a feature')} title={t('Feedback: report a bug or ask for a feature')}>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" aria-hidden>
            <path d="M4 5h16v11H9l-5 4z" />
          </svg>
          <span>{t('Feedback')}</span>
        </button>
      )}
      {tapped && !riding && (
        <TapMenu
          tapped={tapped}
          tappedPhotos={tappedPhotos}
          iron={iron}
          startAt={startAt}
          setHomeAt={setHomeAt}
          pickDestination={pickDestination}
          addPoint={addPoint}
          setNaming={setNaming}
          setTapped={setTapped}
        />
      )}

      {fly.on && !riding && <FlyBar fly={fly} />}

      {replay && replayNow && !riding && (
        <ReplayBar
          replay={replay}
          replayNow={replayNow}
          replayS={rec.replayS}
          setReplayS={rec.setReplayS}
          playing={rec.playing}
          setPlaying={rec.setPlaying}
          playX={rec.playX}
          setPlayX={rec.setPlayX}
          gpxOfRecording={gpxOfRecording}
          closeReplay={closeReplay}
        />
      )}

      <section ref={panelEl} className={`panel ${open ? '' : 'closed'}`} hidden={riding || !!replay || fly.on}>
        <button className="grip" onClick={() => setOpen(!open)} aria-label={open ? t('Hide options') : t('Show options')}>
          <span />
        </button>

        <PanelSummary
          route={route}
          longPlan={longPlan}
          message={message}
          busy={busy}
          mode={mode}
          cancelPlan={() => {
            requestNo.current++;
            planStop.current();
            setBusy(false);
            setMessage(t('Planning cancelled. Change the ride to plan again.'));
          }}
          saveRoute={(route) =>
            setNaming({
              kind: 'route',
              name: routeName(route),
            })
          }
          gpxRoute={(route) => {
            const name = routeName(route);
            const make = (counted: boolean) => {
              exportGpx(name, route.coords, gpxStops(route));
              // on trial, admins: the route taken as GPX goes into the ridden roads, untickable later
              if (counted) keepRidden(name, route.coords, route.km, route.hours);
            };
            if (me?.admin) setGpxAsk({ name, make });
            else make(false);
          }}
          download={download}
          keepOffline={keepOffline}
          planFailed={planFailed}
          signIn={signIn}
          retry={() => setRetryNo((n) => n + 1)}
          offlineCount={offlineList.length}
          openSaved={() => setShowSaved(true)}
          choices={choices}
          pickChoice={pickChoice}
          preview={() => {
            countEvent('preview');
            fly.start();
          }}
        />
        {/* everything under km and h scrolls; the summary and the ride buttons stay put */}
        <div className="panel-scroll">
        <RouteNotes
          download={download}
          downloadStop={downloadStop}
          route={route}
          message={message}
          signedOut={signedOut}
          signIn={signIn}
          following={following}
          busy={busy}
          followTrack={followTrack}
          longPlan={longPlan}
          me={me}
          added={added}
          applyStops={applyStops}
          rain={rain}
          soft={soft}
          weather={weather}
          riding={riding}
          leaveAt={leaveAt}
          setLeaveAt={setLeaveAt}
          wxOpen={wxOpen}
          setWxOpen={setWxOpen}
        />

        {open && (
          <Planner
            mode={mode}
            setMode={setMode}
            iron={iron}
            setIron={setIron}
            home={home}
            start={start}
            startIsGps={startIsGps}
            startIsDefault={startIsDefault}
            startName={startName}
            editStart={editStart}
            setEditStart={setEditStart}
            startQuery={startQuery}
            setStartQuery={setStartQuery}
            startPlaces={startPlaces}
            pickStart={pickStart}
            startFrom={startFrom}
            setHomeAt={setHomeAt}
            rideHome={rideHome}
            ironPanel={
              iron ? (
                <IronPanel
                  mode={mode}
                  setMode={setMode}
                  iron={iron}
                  setIron={setIron}
                  ironShape={ironShape}
                  setIronShape={setIronShape}
                  ironStation={ironStation}
                  setIronStation={setIronStation}
                  ironStart={ironStart}
                  setIronStart={setIronStart}
                  route={route}
                  ironLog={ironLog}
                  exportLog={exportLog}
                  saveLog={saveLog}
                />
              ) : null
            }
            targetBy={targetBy}
            setTargetBy={setTargetBy}
            hours={hours}
            setHours={setHours}
            km={km}
            setKm={setKm}
            end={end}
            query={query}
            setQuery={setQuery}
            savedPlaces={savedPlaces}
            setNaming={setNaming}
            places={places}
            pickDestination={pickDestination}
            points={points}
            setPoints={setPoints}
            pointQuery={pointQuery}
            setPointQuery={setPointQuery}
            pointPlaces={pointPlaces}
            addPoint={addPoint}
            weights={weights}
            setWeights={setWeights}
            bikePanel={<BikePanel garage={garage} planKm={route?.fuel?.planKm} />}
            gravel={gravel}
            setGravel={setGravel}
            rough={rough}
            setRough={setRough}
            me={me}
            shun={shun}
            setShunKey={setShunKey}
            setFeedback={setFeedback}
            signOut={signOut}
          />
        )}

        {keptRideState && !riding && <KeptRide keptRideState={keptRideState} setKeptRideState={setKeptRideState} continueRide={continueRide} />}
        <RecordRow recordOn={rec.recordOn} setRecordOn={rec.setRecordOn} freeRec={rec.freeRec} startFreeRec={rec.startFreeRec} stopFreeRec={rec.stopFreeRec} />
        </div>
        <PlanActions
          mode={mode}
          busy={busy}
          canStart={!!start}
          hasRoute={!!route}
          anotherLoop={() => {
            anotherTap.current = true;
            setSeed((s) => s + 1);
          }}
          ride={ride}
        />
      </section>

      {feedback && <FeedbackSheet feedback={feedback} setFeedback={setFeedback} sendFeedback={sendFeedback} sheetRef={feedbackRef} />}

      {showSaved && (
        <SavedSheet
          sheetRef={savedRef}
          setShowSaved={setShowSaved}
          savedError={savedError}
          signedOut={signedOut}
          signIn={signIn}
          me={me}
          signOut={signOut}
          downloadData={downloadData}
          offlineList={offlineList}
          openOffline={openOffline}
          dropOffline={dropOffline}
          sureDel={sureDel}
          twice={twice}
          importGpx={importGpx}
          trackNote={trackNote}
          asDrawn={asDrawn}
          setAsDrawn={setAsDrawn}
          tracks={tracks}
          followTrack={followTrack}
          recordings={recordings}
          newKm={ridden?.newKm ?? null}
          openRecording={openRecording}
          gpxOfRecording={gpxOfRecording}
          deleteRecording={deleteRecording}
          countRecording={countRecording}
          savedRoutes={savedRoutes}
          openRoute={openRoute}
          gpxOfSaved={takeSavedGpx}
          deleteRoute={deleteRoute}
          savedPlaces={savedPlaces}
          pickDestination={pickDestination}
          startAt={startAt}
          deletePlace={deletePlace}
        />
      )}

      {gpxAsk && (
        <GpxDialog
          ask={gpxAsk}
          counted={countRidden}
          setCounted={(on) => {
            setCountRidden(on);
            store('motonav.gpxRidden', { on });
          }}
          close={() => setGpxAsk(null)}
          formRef={gpxRef}
        />
      )}
      {naming && <NamingDialog naming={naming} setNaming={setNaming} confirmNaming={confirmNaming} formRef={namingRef} />}
    </div>
  );
}
