'use client';
// A small turning preview of one of the 3D bikes shown on the map while riding
// (lib/bikeLayer.ts). Every preview on the page shares one WebGL renderer: it draws
// each visible bike in turn and copies the picture to that preview's own canvas,
// so a garage of twelve bikes does not run out of the browser's WebGL contexts.
// With reduced motion the bike stands still, turned three-quarters to the viewer.
import { useEffect, useRef } from 'react';
import type * as THREE_NS from 'three';

type Entry = { canvas: HTMLCanvasElement; kind: string; visible: boolean };
const W = 320;
const H = 200;

let shared: Promise<{ draw: (e: Entry, angle: number) => void }> | null = null;
const entries = new Set<Entry>();
let frame = 0;
let started = 0;

function renderer() {
  shared ??= Promise.all([import('three'), import('@/lib/bikeLayer')]).then(([THREE, { buildBikeModel }]) => {
    const gl = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    gl.setPixelRatio(1);
    gl.setSize(W, H, false);
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 2.4);
    sun.position.set(2, 4, 3);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(30, W / H, 0.1, 50);
    camera.position.set(0, 1.3, 4.3);
    camera.lookAt(0, 0.62, 0);
    const models = new Map<string, THREE_NS.Group>();
    const draw = (e: Entry, angle: number) => {
      let m = models.get(e.kind);
      if (!m) {
        m = buildBikeModel(e.kind);
        models.set(e.kind, m);
        scene.add(m);
      }
      for (const [k, g] of models) g.visible = k === e.kind;
      m.rotation.y = angle;
      gl.render(scene, camera);
      const ctx = e.canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(gl.domElement, 0, 0);
    };
    return { draw };
  });
  return shared;
}

const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function tick(now: number) {
  frame = 0;
  if (!entries.size) return;
  started ||= now;
  const angle = Math.PI - 0.7 + (still() ? 0 : ((now - started) / 1000) * 0.5); // the models face -z: start three-quarters from the front // about one turn in 12 s
  renderer().then(({ draw }) => {
    for (const e of entries) if (e.visible) draw(e, angle);
  });
  if (!still()) frame = requestAnimationFrame(tick);
}
const wake = () => {
  if (!frame) frame = requestAnimationFrame(tick);
};

export default function BikeModel({ kind, label }: { kind: string; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const e: Entry = { canvas, kind, visible: true };
    entries.add(e);
    // only bikes on screen are drawn
    const seen = new IntersectionObserver(([x]) => {
      e.visible = x.isIntersecting;
      wake();
    });
    seen.observe(canvas);
    wake();
    return () => {
      seen.disconnect();
      entries.delete(e);
    };
  }, [kind]);
  return <canvas ref={ref} className="bike-model" width={W} height={H} role="img" aria-label={label} />;
}
