// The map: made once with its base layers, then the layers kept in step with the app's state (moved out of App.tsx).
import { useEffect, useRef, useState, type RefObject } from 'react';
import * as maplibregl from 'maplibre-gl';
import mlcontour from 'maplibre-contour';
import { addCutWhite, CUT_WHITE, shrunk } from '@/lib/cutWhite';
import { sliceKm, type GpxTrack } from '@/lib/gpx';
import { t } from '@/lib/i18n';
import type { Forecast, rainView, Samples } from '@/lib/rain';
import type { RoadEventLike, RouteEvent } from '@/lib/roadEventsOn';
import { GROUPS } from './kinds';
import type { LonLat, Mode, Place, Poi, Route } from './types';

// The 3D ground's heights while planning and in the route preview: 1.5 times
// true, so hills show and mountains stand up when the map is tilted. On the
// ride it is true height (1), where the bike stands on the ground and the
// road ahead must look as it is.
export const GROUND_PLAN = 1.5;
import { FALLBACK_START, HEIGHT_TILES, TRACK_PART_KM } from './util';

export type ViewAt = { center: LonLat; zoom: number } | null;

// Opened as /app?at=lon,lat,zoom (the admin page's "Show on map"): the map
// starts there and stays there until the first route has been drawn.
export function useViewAt() {
  const viewAt = useRef<ViewAt | undefined>(undefined);
  if (viewAt.current === undefined) {
    viewAt.current = null;
    if (typeof window !== 'undefined') {
      const v = (new URLSearchParams(window.location.search).get('at') ?? '').split(',').map(Number);
      if (v.length === 3 && v.every(Number.isFinite) && Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 85 && v[2] >= 2 && v[2] <= 18) viewAt.current = { center: [v[0], v[1]], zoom: v[2] };
    }
  }
  return viewAt as RefObject<ViewAt>;
}

// Makes the map and its base layers, sends taps on it to the stop card or the tap menu,
// and keeps the start and finish markers in place. Gives whether the map has loaded.
export function useMapSetup({
  mapEl,
  map,
  panelEl,
  viewAt,
  ridingRef,
  locate,
  setTapped,
  setPoi,
  start,
  end,
  mode,
}: {
  mapEl: RefObject<HTMLDivElement | null>;
  map: RefObject<maplibregl.Map | null>;
  panelEl: RefObject<HTMLElement | null>;
  viewAt: RefObject<ViewAt>;
  ridingRef: RefObject<boolean>;
  locate: () => void;
  setTapped: (p: LonLat | null) => void;
  setPoi: (p: Poi | null) => void;
  start: LonLat | null;
  end: Place | null;
  mode: Mode;
}) {
  const startMarker = useRef<maplibregl.Marker | null>(null);
  const endMarker = useRef<maplibregl.Marker | null>(null);
  const [mapReady, setMapReady] = useState(false);
  useEffect(() => {
    maplibregl.setWorkerUrl('/maplibre/maplibre-gl-worker.mjs');
    const m = new maplibregl.Map({
      container: mapEl.current!,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: viewAt.current?.center ?? FALLBACK_START,
      zoom: viewAt.current?.zoom ?? 7,
      maxPitch: 85, // the rider view looks along the road, far past the usual 60
      attributionControl: { compact: true },
    });
    map.current = m;
    if (process.env.NODE_ENV !== 'production') Object.assign(window, { __motonavMap: m }); // for the headless checks
    m.on('load', () => {
      // asked to show a place: put it in the part of the map the panel leaves free
      if (viewAt.current) {
        const box = m.getContainer().getBoundingClientRect();
        const top = panelEl.current?.getBoundingClientRect().top ?? box.bottom;
        const covered = Math.min(Math.max(0, box.bottom - top), box.height - 220);
        m.jumpTo({ center: viewAt.current.center, zoom: viewAt.current.zoom, padding: { top: 0, left: 0, right: 0, bottom: covered } });
      }
      // The base style draws islands, hamlets and villages at 9 to 12 px and
      // stops growing them at zoom 11 or 12: too small on a phone on the bike.
      const grow: Record<string, maplibregl.ExpressionSpecification> = {
        label_other: ['interpolate', ['linear'], ['zoom'], 8, 12, 12, 14, 16, 17],
        label_village: ['interpolate', ['linear'], ['zoom'], 7, 12, 11, 14, 16, 18],
        label_town: ['interpolate', ['linear'], ['zoom'], 7, 13, 11, 16, 16, 20],
        water_name_point_label: ['interpolate', ['linear'], ['zoom'], 0, 11, 8, 14, 14, 17],
      };
      for (const [id, size] of Object.entries(grow)) {
        if (!m.getLayer(id)) continue;
        m.setLayoutProperty(id, 'text-size', size);
        m.setPaintProperty(id, 'text-halo-width', 1.6);
      }
      // Sky above the horizon, and haze over the far distance, for the low ride views.
      m.setSky({
        'sky-color': '#8ec5f0',
        'horizon-color': '#e6eef5',
        'fog-color': '#e6eef5',
        'sky-horizon-blend': 0.6,
        'horizon-fog-blend': 0.7,
        'fog-ground-blend': 0.6,
        'atmosphere-blend': 0,
      });
      // Under the route: roads coloured by scenery score, pale = plain, dark green = scenic.
      m.addSource('scenery', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({
        id: 'scenery',
        type: 'line',
        source: 'scenery',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['interpolate', ['linear'], ['get', 's'], 0, '#b3aa98', 2.5, '#c3cc7a', 5, '#6cc070', 7.5, '#1f8a44', 10, '#00441b'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 2, 11, 3.5, 14, 6],
        },
      });
      // An imported track, drawn under the route made from it: where the
      // roads could not follow, the rider still sees where the track goes.
      m.addSource('track', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({
        id: 'track',
        type: 'line',
        source: 'track',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#b28dff', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 2, 14, 4, 18, 8], 'line-dasharray': [1, 1.5] },
      });
      // The other loops the planner found, faded under the chosen one: a tap picks one.
      m.addSource('route-others', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      // dark over a light edge: seen on the map and on aerial photos alike
      m.addLayer({
        id: 'route-others-edge',
        type: 'line',
        source: 'route-others',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-opacity': 0.7, 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 6, 5, 17, 8, 22, 46] },
      });
      m.addLayer({
        id: 'route-others',
        type: 'line',
        source: 'route-others',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#3d4b66', 'line-opacity': 0.85, 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 6, 3, 17, 5, 22, 40] },
      });
      m.addLayer({
        id: 'route-others-label',
        type: 'symbol',
        source: 'route-others',
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 260, 'text-field': ['get', 'label'], 'text-size': 14, 'text-font': ['Noto Sans Regular'], 'text-allow-overlap': false },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#0b1220', 'text-halo-width': 2 },
      });
      m.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({
        id: 'route-casing',
        type: 'line',
        source: 'route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        // wider close up, so the line still reads as the road to follow at street level
        paint: { 'line-color': '#0b1220', 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17, 8, 22, 60], 'line-opacity': 0.55 },
      });
      m.addLayer({
        id: 'route',
        type: 'line',
        source: 'route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ff6a1a', 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17, 5, 22, 46] },
      });
      // Stretches of the route with rain in the forecast, drawn over it.
      m.addSource('rain', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({
        id: 'rain',
        type: 'line',
        source: 'rain',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['interpolate', ['linear'], ['get', 'mm'], 0.2, '#7cc4ff', 2, '#2f7dff', 5, '#1b3fd1'],
          'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17, 5, 22, 46],
        },
      });
      const empty = { type: 'FeatureCollection' as const, features: [] };
      m.addSource('pois', { type: 'geojson', data: empty });
      m.addLayer({
        id: 'pois',
        type: 'circle',
        source: 'pois',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 3.5, 11, 6, 14, 9],
          'circle-color': ['get', 'color'],
          'circle-stroke-color': ['case', ['==', ['get', 'kind'], 'camera'], '#e5383b', '#10151f'],
          'circle-stroke-width': ['case', ['==', ['get', 'kind'], 'camera'], 2.5, 1.5],
        },
      });
      // Speed cameras get a sign on a post. A dot lying on the road cannot be
      // seen from rider level; the sign stands upright in every view.
      const sign = document.createElement('canvas');
      sign.width = 72;
      sign.height = 104;
      const g = sign.getContext('2d');
      if (g) {
        g.fillStyle = '#10151f';
        g.fillRect(33, 66, 6, 36); // post
        g.beginPath();
        g.roundRect(4, 4, 64, 64, 12);
        g.fillStyle = '#ffffff';
        g.fill();
        g.lineWidth = 7;
        g.strokeStyle = '#e5383b';
        g.stroke();
        g.fillStyle = '#10151f'; // the camera: body, viewfinder, lens
        g.beginPath();
        g.roundRect(16, 26, 40, 28, 5);
        g.fill();
        g.fillRect(27, 19, 18, 9);
        g.beginPath();
        g.arc(36, 40, 9, 0, Math.PI * 2);
        g.fillStyle = '#ffffff';
        g.fill();
        g.beginPath();
        g.arc(36, 40, 5, 0, Math.PI * 2);
        g.fillStyle = '#e5383b';
        g.fill();
        m.addImage('camera-sign', g.getImageData(0, 0, 72, 104), { pixelRatio: 2 });
        m.addLayer({
          id: 'cameras',
          type: 'symbol',
          source: 'pois',
          filter: ['==', ['get', 'kind'], 'camera'],
          minzoom: 9,
          layout: {
            'icon-image': 'camera-sign',
            'icon-anchor': 'bottom',
            'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 14, 0.9, 18, 1.5],
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
            'icon-pitch-alignment': 'viewport',
            'icon-rotation-alignment': 'viewport',
          },
        });
      }
      // Planned fuel stops stand out from the other stations.
      m.addSource('fuelstops', { type: 'geojson', data: empty });
      m.addLayer({
        id: 'fuelstops',
        type: 'circle',
        source: 'fuelstops',
        paint: { 'circle-radius': 11, 'circle-color': '#ffd23f', 'circle-stroke-color': '#10151f', 'circle-stroke-width': 3 },
      });
      // What the road authorities report: works, closures, accidents, hazards (on trial, admins).
      m.addSource('roadevents', { type: 'geojson', data: empty });
      m.addLayer({
        id: 'roadevents-line',
        type: 'line',
        source: 'roadevents',
        filter: ['==', ['geometry-type'], 'LineString'],
        layout: { 'line-cap': 'round' },
        paint: { 'line-width': 5, 'line-opacity': 0.75, 'line-color': ['match', ['get', 'kind'], 'closed', '#ff4d3d', 'accident', '#ff4d3d', 'jam', '#c1121f', 'hazard', '#ffd23f', '#ff9f1c'] },
      });
      m.addLayer({
        id: 'roadevents',
        type: 'circle',
        source: 'roadevents',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': ['match', ['get', 'kind'], 'closed', 9, 'accident', 9, 'jam', 9, 7],
          'circle-color': ['match', ['get', 'kind'], 'closed', '#ff4d3d', 'accident', '#ff4d3d', 'jam', '#c1121f', 'hazard', '#ffd23f', '#ff9f1c'],
          'circle-stroke-color': ['match', ['get', 'kind'], 'closed', '#ffffff', '#10151f'],
          'circle-stroke-width': 2.5,
        },
      });
      setMapReady(true);
    });
    m.on('click', (e) => {
      // A tap on a stop opens that stop; anywhere else offers start/destination.
      const box: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - 12, e.point.y - 12],
        [e.point.x + 12, e.point.y + 12],
      ];
      const layers = ['fuelstops', 'roadevents', 'cameras', 'pois'].filter((id) => m.getLayer(id));
      const hit = layers.length ? m.queryRenderedFeatures(box, { layers })[0] : undefined;
      // a tap on another loop picks it (useMapLayers hears 'pickloop'); not a start or destination here
      const loop = !hit && !ridingRef.current && m.getLayer('route-others') ? m.queryRenderedFeatures(box, { layers: ['route-others'] })[0] : undefined;
      if (loop) {
        m.getContainer().dispatchEvent(new CustomEvent('pickloop', { detail: loop.properties?.n }));
        return;
      }
      if (hit) {
        setTapped(null);
        setPoi(JSON.parse(hit.properties.poi));
      } else if (ridingRef.current) {
        // While riding only a tap on a stop does something: gloves brush the screen.
        setPoi(null);
      } else {
        setPoi(null);
        setTapped([e.lngLat.lng, e.lngLat.lat]);
      }
    });
    locate();
    return () => m.remove();
  }, [locate]);

  // --- markers ---
  useEffect(() => {
    if (!map.current || !start) return;
    if (!startMarker.current) {
      const el = document.createElement('div');
      el.className = 'marker marker-start';
      startMarker.current = new maplibregl.Marker({ element: el }).setLngLat(start).addTo(map.current);
    } else startMarker.current.setLngLat(start);
  }, [start]);

  useEffect(() => {
    if (!map.current) return;
    const show = mode === 'ab' && end;
    if (!show) {
      endMarker.current?.remove();
      endMarker.current = null;
      return;
    }
    if (!endMarker.current) {
      const el = document.createElement('div');
      el.className = 'marker marker-end';
      endMarker.current = new maplibregl.Marker({ element: el }).setLngLat(end.point).addTo(map.current);
    } else endMarker.current.setLngLat(end.point);
  }, [end, mode]);
  return mapReady;
}

// The layers drawn from the app's state: the route, rain on it, the stops, the scenery colours,
// road reports, buildings, the shape of the land, aerial photos and an imported track.
// Gives the scenery legend's hint and the road reports' credit line.
export function useMapLayers({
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
  admin,
  buildings,
  sat,
  satFi,
  satDk,
  following,
  choices,
  pickChoice,
}: {
  map: RefObject<maplibregl.Map | null>;
  mapReady: boolean;
  panelEl: RefObject<HTMLElement | null>;
  viewAt: RefObject<ViewAt>;
  ridingRef: RefObject<boolean>;
  route: Route | null;
  weather: { s: Samples; f: Forecast } | null;
  rain: ReturnType<typeof rainView> | null;
  riding: boolean;
  open: boolean;
  show: string[];
  sceneryLayer: boolean;
  roadReports: boolean;
  admin: boolean | undefined;
  buildings: boolean;
  sat: boolean;
  satFi: boolean;
  satDk: boolean;
  following: { track: GpxTrack; fromKm: number } | null;
  choices: Route[]; // the loops to pick from, the shown one among them (empty: nothing to pick)
  pickChoice: (n: number) => void;
}) {
  const [sceneryHint, setSceneryHint] = useState('');
  const [reportCredit, setReportCredit] = useState('');
  // --- draw the route ---
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    const src = m.getSource('route') as maplibregl.GeoJSONSource;
    src.setData(
      route
        ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: route.coords } }
        : { type: 'FeatureCollection', features: [] },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, mapReady]);
  // --- the other loops to pick from ---
  const pickRef = useRef(pickChoice);
  useEffect(() => {
    pickRef.current = pickChoice;
  });
  const choiceAt = route ? choices.findIndex((c) => c.coords === route.coords) : -1;
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    (m.getSource('route-others') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features:
        choiceAt < 0 || riding
          ? []
          : choices.flatMap((c, n) =>
              n === choiceAt ? [] : [{ type: 'Feature' as const, properties: { n, label: String(n + 1) }, geometry: { type: 'LineString' as const, coordinates: c.coords } }],
            ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choices, choiceAt, riding, mapReady]);
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    const tap = (e: Event) => {
      const n = (e as CustomEvent).detail;
      if (typeof n === 'number') pickRef.current(n);
    };
    const over = () => (m.getCanvas().style.cursor = 'pointer');
    const out = () => (m.getCanvas().style.cursor = '');
    m.getContainer().addEventListener('pickloop', tap);
    m.on('mouseenter', 'route-others', over);
    m.on('mouseleave', 'route-others', out);
    return () => {
      m.getContainer().removeEventListener('pickloop', tap);
      m.off('mouseenter', 'route-others', over);
      m.off('mouseleave', 'route-others', out);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady]);
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    (m.getSource('rain') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features:
        rain && route
          ? rain.stretches.map((x) => ({
              type: 'Feature' as const,
              properties: { mm: x.mm },
              geometry: { type: 'LineString' as const, coordinates: sliceKm(route.coords, x.fromKm, x.toKm) },
            }))
          : [],
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weather, mapReady]);

  // --- show the whole route in the part of the map the panel leaves free ---
  // On a new route, when a ride ends, and when the panel is opened or
  // minimised: the route moves to the middle of what can be seen. Opening or
  // minimising the panel leaves the map alone when none of the route is on
  // screen: the rider has moved away to look at something else.
  const fitFor = useRef<{ coords: unknown; riding: boolean } | null>(null);
  useEffect(() => {
    const m = map.current;
    // While riding the map follows the rider; a reroute must not zoom out.
    if (!m || !mapReady || !route || ridingRef.current) return;
    const panelOnly = fitFor.current?.coords === route.coords && fitFor.current?.riding === riding;
    fitFor.current = { coords: route.coords, riding };
    if (viewAt.current) {
      viewAt.current = null; // asked to show a place: the first route does not pull the map away
      return;
    }
    if (panelOnly) {
      const seen = m.getBounds();
      const step = Math.max(1, Math.floor(route.coords.length / 500));
      let onScreen = false;
      for (let i = 0; i < route.coords.length && !onScreen; i += step) onScreen = seen.contains(route.coords[i] as [number, number]);
      if (!onScreen) return;
    }
    // after the panel has taken its new size
    const t = setTimeout(() => {
      // with loops to pick from, all of them in view (picking one then leaves the map still)
      const boxes = choiceAt >= 0 ? choices.map((c) => c.bbox) : [route.bbox];
      const minLon = Math.min(...boxes.map((b) => b[0]));
      const minLat = Math.min(...boxes.map((b) => b[1]));
      const maxLon = Math.max(...boxes.map((b) => b[2]));
      const maxLat = Math.max(...boxes.map((b) => b[3]));
      const box = m.getContainer().getBoundingClientRect();
      const top = panelEl.current?.getBoundingClientRect().top ?? box.bottom;
      const covered = Math.min(Math.max(0, box.bottom - top), box.height - 220);
      m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); // a ride leaves its own behind
      m.fitBounds(
        [
          [minLon, minLat],
          [maxLon, maxLat],
        ],
        { padding: { top: 60, left: 40, right: 70, bottom: covered + 30 }, bearing: 0, pitch: 0, duration: 600 },
      );
    }, 80);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route?.coords, mapReady, riding, open]);

  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    const kinds = new Set(GROUPS.filter((g) => show.includes(g.key)).flatMap((g) => g.kinds));
    const feature = (x: Poi) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [x.lon, x.lat] },
      properties: { kind: x.kind, color: GROUPS.find((g) => g.kinds.includes(x.kind))?.color ?? '#fff', poi: JSON.stringify(x) },
    });
    (m.getSource('pois') as maplibregl.GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: (route?.pois ?? []).filter((x) => kinds.has(x.kind)).map(feature),
    });
    (m.getSource('fuelstops') as maplibregl.GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: (route?.fuel?.stops ?? []).map(feature),
    });
  }, [route, show, mapReady]);

  // Scenery layer: the scored roads for the part of the map on screen.
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    const src = m.getSource('scenery') as maplibregl.GeoJSONSource;
    const empty = { type: 'FeatureCollection' as const, features: [] };
    if (!sceneryLayer) {
      src.setData(empty);
      setSceneryHint('');
      return;
    }
    let ctrl: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        ctrl?.abort();
        if (m.getZoom() < 6) {
          src.setData(empty);
          setSceneryHint(t('Zoom in to see scenery colours'));
          return;
        }
        ctrl = new AbortController();
        const b = m.getBounds();
        try {
          const res = await fetch(
            `/api/scenery?bbox=${b.getWest().toFixed(4)},${b.getSouth().toFixed(4)},${b.getEast().toFixed(4)},${b.getNorth().toFixed(4)}&zoom=${m.getZoom().toFixed(1)}`,
            { signal: ctrl.signal },
          );
          const data = await res.json();
          if (!res.ok) return;
          src.setData(data);
          setSceneryHint(data.zoomIn ? t('Zoom in to see all roads') : data.features.length ? '' : t('No scored roads here yet'));
        } catch {
          /* map moved on, or the server is restarting: the next move retries */
        }
      }, 250);
    };
    load();
    m.on('moveend', load);
    return () => {
      m.off('moveend', load);
      if (timer) clearTimeout(timer);
      ctrl?.abort();
    };
  }, [sceneryLayer, mapReady]);

  // Road reports: the ones on the route always; with the switch on, also everything on screen.
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady || !admin) return;
    const src = m.getSource('roadevents') as maplibregl.GeoJSONSource;
    const onRoute: RoadEventLike[] = (route?.events ?? []).map((e) => ({ ...e, point: [e.lon, e.lat] as LonLat }));
    const draw = (list: RoadEventLike[]) => {
      const seen = new Set<string>();
      const features: { type: 'Feature'; properties: Record<string, string>; geometry: { type: 'Point'; coordinates: LonLat } | { type: 'LineString'; coordinates: LonLat[] } }[] = [];
      for (const e of [...onRoute, ...list]) {
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        const name = [e.title, e.detail].filter(Boolean).join('. ').slice(0, 300);
        const alongKm = (e as Partial<RouteEvent>).alongKm ?? 0;
        const poi = JSON.stringify({ kind: `ev-${e.kind}`, name, lon: e.point[0], lat: e.point[1], alongKm, offKm: 0 });
        features.push({ type: 'Feature', properties: { kind: e.kind, poi }, geometry: { type: 'Point', coordinates: e.point } });
        if (e.line && e.line.length > 1) features.push({ type: 'Feature', properties: { kind: e.kind }, geometry: { type: 'LineString', coordinates: e.line } });
      }
      src.setData({ type: 'FeatureCollection', features });
    };
    draw([]);
    if (!roadReports) {
      setReportCredit('');
      return;
    }
    let ctrl: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        ctrl?.abort();
        if (m.getZoom() < 7) return draw([]);
        ctrl = new AbortController();
        const b = m.getBounds();
        try {
          const res = await fetch(`/api/roadevents?bbox=${b.getWest().toFixed(3)},${b.getSouth().toFixed(3)},${b.getEast().toFixed(3)},${b.getNorth().toFixed(3)}`, { signal: ctrl.signal });
          if (!res.ok) return;
          const d = await res.json();
          draw(d.events ?? []);
          const here = new Set((d.events ?? []).map((e: RoadEventLike) => e.country));
          setReportCredit((d.sources ?? []).filter((x: { country: string; n: number }) => x.n && here.has(x.country)).map((x: { credit: string }) => x.credit).join('; '));
        } catch {
          /* the map moved on, or no signal: the next move asks again */
        }
      }, 400);
    };
    load();
    m.on('moveend', load);
    const again = setInterval(load, 180000); // an accident reported meanwhile shows without moving the map
    return () => {
      m.off('moveend', load);
      clearInterval(again);
      if (timer) clearTimeout(timer);
      ctrl?.abort();
    };
  }, [roadReports, mapReady, route, admin]);
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    for (const id of ['building', 'building-3d']) if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', buildings ? 'visible' : 'none');
  }, [buildings, mapReady]);
  // The shape of the land, always on: the ground itself in 3D, height lines,
  // shading, and a colour for high ground. Low land keeps the map's own
  // colours, so flat country does not turn one tint. Over aerial photos only
  // the 3D ground and the height lines stay.
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    if (!m.getSource('height')) {
      // One download per height tile, shared by the shading, the 3D ground and the lines.
      const dem = new mlcontour.DemSource({ url: HEIGHT_TILES, encoding: 'terrarium', maxzoom: 13, worker: true, cacheSize: 150 });
      dem.setupMaplibre(maplibregl);
      const credit = 'Height data: Mapzen Terrain Tiles, EU-DEM and others';
      m.addSource('height', { type: 'raster-dem', tiles: [dem.sharedDemProtocolUrl], encoding: 'terrarium', tileSize: 256, maxzoom: 13, attribution: credit });
      m.addSource('ground', { type: 'raster-dem', tiles: [dem.sharedDemProtocolUrl], encoding: 'terrarium', tileSize: 256, maxzoom: 13 });
      m.addSource('contours', {
        type: 'vector',
        // metres between lines at each zoom: [thin lines, thick lines]
        tiles: [dem.contourProtocolUrl({ thresholds: { 10: [200, 1000], 11: [100, 500], 12: [50, 250], 13: [20, 100], 14: [10, 50] }, elevationKey: 'ele', levelKey: 'level', contourLayer: 'contours' })],
        maxzoom: 15,
      });
      m.addLayer(
        {
          id: 'height-tint',
          type: 'color-relief',
          source: 'height',
          paint: {
            'color-relief-opacity': 0.55,
            // nothing below 150 m; green hills, tan and brown to the tree line, grey rock, white where snow stays
            'color-relief-color': ['interpolate', ['linear'], ['elevation'], 150, 'rgba(200,220,190,0)', 300, '#cfe0c0', 500, '#c2cfa3', 800, '#c9b88e', 1400, '#bfa27e', 2000, '#a8917a', 2500, '#a9a5a2', 2900, '#cdcbc9', 3300, '#f4f4f4'],
          },
        },
        m.getLayer('water') ? 'water' : m.getLayer('boundary_3') ? 'boundary_3' : 'scenery',
      );
      m.addLayer(
        { id: 'height', type: 'hillshade', source: 'height', paint: { 'hillshade-exaggeration': 0.45, 'hillshade-shadow-color': '#3d4b3f', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#5a6b5c' } },
        m.getLayer('tunnel_motorway_link_casing') ? 'tunnel_motorway_link_casing' : m.getLayer('boundary_3') ? 'boundary_3' : 'scenery',
      );
      const under = m.getLayer('boundary_3') ? 'boundary_3' : 'scenery';
      m.addLayer({ id: 'contours', type: 'line', source: 'contours', 'source-layer': 'contours', minzoom: 10, paint: { 'line-color': '#7a5a3c', 'line-opacity': 0.4, 'line-width': ['match', ['get', 'level'], 1, 1.2, 0.5] } }, under);
      m.addLayer(
        {
          id: 'contour-text',
          type: 'symbol',
          source: 'contours',
          'source-layer': 'contours',
          minzoom: 12,
          filter: ['>', ['get', 'level'], 0],
          layout: { 'symbol-placement': 'line', 'text-size': 11, 'text-field': ['concat', ['to-string', ['get', 'ele']], ' m'], 'text-font': ['Noto Sans Regular'] },
          paint: { 'text-color': '#5d452e', 'text-halo-color': 'rgba(255,255,255,.8)', 'text-halo-width': 1.2 },
        },
        under,
      );
      m.setTerrain({ source: 'ground', exaggeration: ridingRef.current ? 1 : GROUND_PLAN });
    }
    m.setLayoutProperty('height', 'visibility', sat ? 'none' : 'visible');
    m.setLayoutProperty('height-tint', 'visibility', sat ? 'none' : 'visible');
    m.setPaintProperty('contours', 'line-color', sat ? '#ffffff' : '#7a5a3c');
    m.setPaintProperty('contours', 'line-opacity', sat ? 0.55 : 0.4);
  }, [sat, mapReady]);
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    const under = m.getLayer('boundary_3') ? 'boundary_3' : 'scenery';
    // Official photos of each country's own survey, read straight from its
    // open service. New ones are for admins until they are opened. The Swiss
    // service also answers outside Switzerland, so it goes lowest.
    const trial = admin === true;
    addCutWhite(); // these services answer white where they have no photo
    const photos: [string, maplibregl.RasterSourceSpecification, boolean][] = [
      // the overview under them all: soft when zoomed in, but it covers every country
      [
        'sat-eu',
        {
          type: 'raster',
          tiles: [`${location.origin}/api/sat/eu/{z}/{x}/{y}?v=2`], // v=2: colour balanced (lib/photoBalance.ts)
          tileSize: 256,
          maxzoom: 11,
          bounds: [-25, 34, 45, 72],
          attribution: 'Overview: <a href="https://cloudless.eox.at">EOxCloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016), CC BY 4.0',
        },
        trial,
      ],
      [
        'sat-it',
        { type: 'raster', tiles: [`${location.origin}/api/sat/it/{z}/{x}/{y}`], tileSize: 256, minzoom: 11, maxzoom: 19, bounds: [6.6, 35.4, 18.6, 47.1], attribution: 'Aerial photos: Geoportale Nazionale, Ministero dell’Ambiente (2012)' },
        trial,
      ],
      // Spain (IGN PNOA, CC BY 4.0) and mainland Portugal (DGT orthophotos 2025, CC BY 4.0):
      // open for every rider (Sami 2026-12-14). Portugal over Spain where the boxes meet.
      [
        'sat-es',
        {
          type: 'raster',
          tiles: [`${CUT_WHITE}://www.ign.es/wmts/pnoa-ma?layer=OI.OrthoimageCoverage&style=default&tilematrixset=GoogleMapsCompatible&Service=WMTS&Request=GetTile&Version=1.0.0&Format=image/jpeg&TileMatrix={z}&TileCol={x}&TileRow={y}`],
          tileSize: 256,
          maxzoom: 19,
          bounds: [-9.4, 35.9, 4.4, 43.9],
          attribution: 'Aerial photos: PNOA, CC BY 4.0 scne.es',
        },
        true,
      ],
      [
        'sat-es-canarias',
        {
          type: 'raster',
          tiles: [`${CUT_WHITE}://www.ign.es/wmts/pnoa-ma?layer=OI.OrthoimageCoverage&style=default&tilematrixset=GoogleMapsCompatible&Service=WMTS&Request=GetTile&Version=1.0.0&Format=image/jpeg&TileMatrix={z}&TileCol={x}&TileRow={y}`],
          tileSize: 256,
          maxzoom: 19,
          bounds: [-18.2, 27.6, -13.4, 29.5],
          attribution: 'Aerial photos: PNOA, CC BY 4.0 scne.es',
        },
        true,
      ],
      // France's service also has satellite pictures of northern Spain up to zoom 12 (404 closer in,
      // where Spain's own photos below show). Sami likes them better than Spain's there, so the box
      // reaches west over Galicia too (2026-12-15); Portugal is drawn over it.
      [
        'sat-fr',
        {
          type: 'raster',
          tiles: [`${CUT_WHITE}://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&FORMAT=image/jpeg&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`],
          tileSize: 256,
          maxzoom: 19,
          bounds: [-9.4, 41.3, 9.7, 51.2],
          attribution: 'Aerial photos: © IGN, Géoplateforme',
        },
        trial,
      ],
      [
        'sat-pt',
        {
          type: 'raster',
          tiles: [`${CUT_WHITE}://geo.dgterritorio.gov.pt/wms/ortos2025/service?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=Ortos2025-RGB&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/jpeg`],
          tileSize: 256,
          maxzoom: 19,
          bounds: [-9.6, 36.9, -6.1, 42.2],
          attribution: 'Aerial photos: Direção-Geral do Território, CC BY 4.0',
        },
        true,
      ],
      [
        'sat-be',
        {
          type: 'raster',
          tiles: [`${CUT_WHITE}://wms.ngi.be/inspire/ortho/service?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=orthoimage_coverage&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/jpeg&cw_z={z}&cw_min=7`],
          tileSize: 256,
          maxzoom: 19,
          bounds: [2.5, 49.45, 6.45, 51.55],
          attribution: 'Aerial photos: © National Geographic Institute of Belgium',
        },
        trial,
      ],
      [
        'sat-nl',
        { type: 'raster', tiles: [`${CUT_WHITE}://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/{z}/{x}/{y}.jpeg`], tileSize: 256, maxzoom: 19, bounds: [3.3, 50.7, 7.25, 53.6], attribution: 'Aerial photos: Beeldmateriaal Nederland, CC BY 4.0' },
        trial,
      ],
      [
        'sat-lu',
        { type: 'raster', tiles: [`${CUT_WHITE}://wmts1.geoportail.lu/opendata/wmts/ortho_latest/GLOBAL_WEBMERCATOR_4_V3/{z}/{x}/{y}.jpeg`], tileSize: 256, maxzoom: 19, bounds: [5.7, 49.4, 6.55, 50.2], attribution: 'Aerial photos: Administration du cadastre et de la topographie, Luxembourg' },
        trial,
      ],
      [
        'sat-ch-east',
        { type: 'raster', tiles: [`${CUT_WHITE}://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg`], tileSize: 256, maxzoom: 19, bounds: [9.65, 45.8, 10.55, 47.07], attribution: 'Aerial photos: ©swisstopo' },
        trial,
      ],
      [
        'sat-at',
        { type: 'raster', tiles: [`${CUT_WHITE}://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/{z}/{y}/{x}.jpeg`], tileSize: 256, maxzoom: 19, bounds: [9.5, 46.35, 17.2, 49.05], attribution: 'Aerial photos: <a href="https://basemap.at/">Datenquelle: basemap.at</a>' },
        trial,
      ],
      [
        'sat-ch',
        { type: 'raster', tiles: [`${CUT_WHITE}://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg`], tileSize: 256, maxzoom: 19, bounds: [5.9, 45.8, 9.65, 47.85], attribution: 'Aerial photos: ©swisstopo' },
        trial,
      ],
      [
        'sat-cz',
        { type: 'raster', tiles: [`${CUT_WHITE}://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/tile/{z}/{y}/{x}`], tileSize: 256, maxzoom: 19, bounds: [12.05, 48.5, 18.9, 51.1], attribution: 'Aerial photos: © ČÚZK' },
        trial,
      ],
      [
        'sat-pl',
        {
          type: 'raster',
          tiles: [`${CUT_WHITE}://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMTS/StandardResolution?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTOFOTOMAPA&STYLE=default&FORMAT=image/jpeg&TILEMATRIXSET=EPSG:3857&TILEMATRIX=EPSG:3857:{z}&TILEROW={y}&TILECOL={x}`],
          tileSize: 256,
          maxzoom: 19,
          bounds: [14.1, 49.0, 24.2, 54.9],
          attribution: 'Aerial photos: © GUGiK, geoportal.gov.pl',
        },
        trial,
      ],
      [
        'sat-dk',
        { type: 'raster', tiles: [`${location.origin}/api/sat/dk/{z}/{x}/{y}?v=2`], tileSize: 256, maxzoom: 19, bounds: [8, 54.5, 15.3, 57.8], attribution: 'Aerial photos: contains data from Klimadatastyrelsen, GeoDanmark orthophotos' },
        satDk,
      ],
      [
        'sat-fi',
        { type: 'raster', tiles: [`${location.origin}/api/sat/fi/{z}/{x}/{y}?v=2`], tileSize: 256, maxzoom: 16, bounds: [19, 59.4, 31.7, 70.2], attribution: 'Aerial photos: National Land Survey of Finland' },
        satFi,
      ],
      [
        'sat-ee',
        { type: 'raster', tiles: [`${CUT_WHITE}://tiles.maaamet.ee/tm/tms/1.0.0/foto@GMC/{z}/{x}/{-y}.jpg`], tileSize: 256, maxzoom: 18, bounds: [21.5, 57.45, 28.3, 59.75], attribution: 'Aerial photos: Republic of Estonia Land and Spatial Development Board' },
        true,
      ],
    ];
    for (const [id, given, have] of photos) {
      const on = sat && have;
      // the tile's zoom rides along at the end, for its colour balance (lib/photoBalance.ts)
      const source = given.tiles?.[0].startsWith(`${CUT_WHITE}://`) ? { ...given, tiles: [`${given.tiles[0]}#z={z}`] } : given;
      if (on && !m.getSource(id)) {
        // Zoomed out, the country is drawn from its zoom 7 tiles made smaller: the surveys' own
        // small-scale tiles leave lakes and bays white. (Italy starts at zoom 11; the overview is small-scale by nature.)
        const whole = id !== 'sat-it' && id !== 'sat-eu' && source.tiles && source.bounds;
        // Not below zoom 5: there one tile would be put together from up to 1,024 survey tiles (16 at zoom 5).
        m.addSource(id, whole ? { ...source, minzoom: Math.max(5, source.minzoom ?? 0), tiles: [shrunk(source.tiles![0], source.bounds as [number, number, number, number])] } : source);
        // under the first road layer: roads, height lines, borders and names are drawn over the photos
        const firstRoad = m.getStyle().layers.find((l) => 'source-layer' in l && l['source-layer'] === 'transportation')?.id;
        m.addLayer({ id, type: 'raster', source: id }, firstRoad ?? (m.getLayer('contours') ? 'contours' : under));
      } else if (!on && m.getSource(id)) {
        m.removeLayer(id);
        m.removeSource(id);
      }
    }
  }, [sat, satFi, satDk, mapReady, admin]);
  // the dashed line of the track being followed
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    (m.getSource('track') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: following
        ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: sliceKm(following.track.coords, following.fromKm, following.fromKm + TRACK_PART_KM) } }]
        : [],
    });
  }, [following, mapReady]);
  return { sceneryHint, reportCredit };
}
