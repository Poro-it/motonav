'use client';

import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

type View = { name: string; ended: boolean; pos: { lon: number; lat: number; ago: number } | null; route: [number, number][] | null };
const seen = (s: number) => (s < 90 ? 'now' : s < 3600 ? `${Math.round(s / 60)} min ago` : 'over an hour ago');

export default function FollowMap({ code }: { code: string }) {
  const el = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View | null>(null);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    maplibregl.setWorkerUrl('/maplibre/maplibre-gl-worker.mjs');
    const map = new maplibregl.Map({ container: el.current!, style: 'https://tiles.openfreemap.org/styles/liberty', center: [25, 59], zoom: 4, attributionControl: { compact: true } });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    const dot = document.createElement('div');
    dot.className = 'follow__rider';
    const marker = new maplibregl.Marker({ element: dot, anchor: 'bottom' });
    let placed = false;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async (first: boolean) => {
      if (stop) return;
      try {
        const res = await fetch(`/api/follow/${encodeURIComponent(code)}${first ? '?route=1' : ''}`, { cache: 'no-store' });
        if (res.status === 404) {
          setGone(true);
          return;
        }
        if (res.ok) {
          const v: View = await res.json();
          setView((old) => ({ ...v, route: v.route ?? old?.route ?? null }));
          if (v.route && v.route.length > 1) {
            const draw = () => {
              if (map.getSource('route')) return;
              map.addSource('route', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: v.route! } } });
              map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#e2641b', 'line-width': 4, 'line-opacity': 0.8 } });
            };
            if (map.isStyleLoaded()) draw();
            else map.once('load', draw);
          }
          if (v.pos) {
            dot.textContent = v.name;
            marker.setLngLat([v.pos.lon, v.pos.lat]);
            if (!placed) {
              marker.addTo(map);
              map.jumpTo({ center: [v.pos.lon, v.pos.lat], zoom: 11 });
              placed = true;
            } else if (!map.getBounds().contains([v.pos.lon, v.pos.lat])) map.easeTo({ center: [v.pos.lon, v.pos.lat] });
          }
          if (v.ended) return;
        }
      } catch {
        /* no connection: try again */
      }
      timer = setTimeout(() => ask(false), 10000);
    };
    void ask(true);
    return () => {
      stop = true;
      clearTimeout(timer);
      map.remove();
    };
  }, [code]);

  const line = gone
    ? 'This link is not valid any more.'
    : !view
      ? 'Looking for the rider…'
      : view.ended
        ? `${view.name}’s ride has ended.`
        : view.pos
          ? `${view.name} is riding. Last seen ${seen(view.pos.ago)}.`
          : `${view.name} has not sent a position yet.`;
  return (
    <>
      <div className="container">
        <h1 className="follow__line" role="status">
          {line}
        </h1>
        <p className="caption">The marker moves by itself. You see only this rider, and only until the ride ends.</p>
      </div>
      <div className="follow__map" ref={el} />
    </>
  );
}
