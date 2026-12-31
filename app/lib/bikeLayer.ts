// The rider's own bike as a small 3D model on the map, in place of the
// arrow. Simple models built from boxes and cylinders: an adventure bike
// (black, gold wheels, three luggage boxes, tall screen), a fat-tyred
// cruiser, a full-dress tourer, a sports bike and a naked bike. Drawn by three.js inside the
// map's own WebGL context, so buildings hide it and it tilts with the map.
import * as THREE from 'three';
import * as maplibregl from 'maplibre-gl';

type LonLat = [number, number];

// A fork leg from the front axle (y, z) up and back towards the bars: `len` long,
// leaning `rake` radians from upright. The front is -z, so the top lies further back (+z).
// Gives the leg's middle and its tilt, as box() takes them.
const forkLeg = (axleY: number, axleZ: number, len: number, rake: number): [number, number, number] => [
  axleY + (len / 2) * Math.cos(rake),
  axleZ + (len / 2) * Math.sin(rake),
  rake,
];

// Metres; y is up, the front points to -z, the wheels stand on y = 0.
function parts() {
  const g = new THREE.Group();
  const mat = (color: number, opts: Partial<THREE.MeshLambertMaterialParameters> = {}) => new THREE.MeshLambertMaterial({ color, ...opts });
  const box = (w: number, h: number, l: number, m: THREE.Material, x: number, y: number, z: number, tilt = 0) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), m);
    b.position.set(x, y, z);
    b.rotation.x = tilt;
    g.add(b);
  };
  // a cylinder lying across the bike (wheels) or along it (pipes, lamp)
  const drum = (r: number, len: number, m: THREE.Material, x: number, y: number, z: number, along = false) => {
    const c = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 22), m);
    if (along) c.rotation.x = Math.PI / 2;
    else c.rotation.z = Math.PI / 2;
    c.position.set(x, y, z);
    g.add(c);
  };
  return { g, mat, box, drum };
}

// A fat-tyred cruiser: long and low, solid disc wheels, wide bars, big
// headlamp, twin pipes on the right, no luggage.
function buildCruiser(): THREE.Group {
  const { g, mat, box, drum } = parts();
  const black = mat(0x121316);
  const gloss = mat(0x23262b);
  const steel = mat(0xb9bec6);
  const bronze = mat(0x8a7350);
  for (const [z, w] of [[-0.86, 0.26], [0.8, 0.3]] as const) {
    drum(0.34, w, black, 0, 0.34, z); // tyre
    drum(0.25, w + 0.01, steel, 0, 0.34, z); // rim edge
    drum(0.22, w + 0.02, gloss, 0, 0.34, z); // solid disc
  }
  box(0.4, 0.36, 0.8, gloss, 0, 0.5, -0.02); // engine
  box(0.46, 0.2, 0.3, bronze, 0, 0.62, -0.05); // air cleaner and heads
  box(0.42, 0.24, 0.6, black, 0, 0.9, -0.25, -0.1); // tank
  box(0.34, 0.1, 0.5, gloss, 0, 0.72, 0.28); // seat
  box(0.34, 0.12, 0.62, black, 0, 0.72, 0.78, 0.12); // rear fender
  box(0.3, 0.06, 0.5, black, 0, 0.71, -0.86); // front fender
  for (const x of [-0.17, 0.17]) box(0.11, 0.9, 0.11, black, x, ...forkLeg(0.34, -0.86, 0.9, 0.5)); // fat fork legs, raked out like a cruiser's
  box(0.36, 0.3, 0.2, gloss, 0, 1.0, -0.62); // headlamp shell, in front of the fork
  drum(0.11, 0.06, mat(0xf2f4f7, { emissive: 0x555555 }), 0, 1.0, -0.73, true); // lamp
  box(1.0, 0.05, 0.06, black, 0, 1.14, -0.36); // wide bars
  for (const x of [-0.5, 0.5]) box(0.05, 0.05, 0.22, black, x, 1.14, -0.26); // grips
  for (const y of [0.3, 0.44]) drum(0.06, 1.1, black, 0.3, y, 0.45, true); // twin pipes
  box(0.16, 0.05, 0.04, mat(0xff2a2a, { emissive: 0xaa0000 }), 0, 0.74, 1.1); // tail light
  for (const x of [-0.22, 0.22]) box(0.05, 0.05, 0.04, mat(0xffa000, { emissive: 0x884400 }), x, 0.7, 1.05); // indicators
  return g;
}

// A full-dress tourer: big fork-mounted fairing with a screen, long hard
// bags low at the sides, a top box with a backrest, low twin pipes.
function buildTourer(): THREE.Group {
  const { g, mat, box, drum } = parts();
  const black = mat(0x121316);
  const gloss = mat(0x1d2025);
  const grey = mat(0x8f959d);
  const red = mat(0xd9341f);
  const chrome = mat(0xc9ced6);
  for (const [z, w] of [[-0.9, 0.2], [0.82, 0.24]] as const) {
    drum(0.34, w, black, 0, 0.34, z); // tyre
    drum(0.24, w + 0.01, gloss, 0, 0.34, z); // wheel
  }
  box(0.44, 0.4, 0.86, gloss, 0, 0.52, -0.02); // engine
  box(0.5, 0.18, 0.3, chrome, 0, 0.6, -0.06); // heads and air cleaner
  box(0.46, 0.26, 0.6, grey, 0, 0.92, -0.26, -0.08); // tank
  box(0.47, 0.03, 0.5, red, 0, 1.055, -0.26, -0.08); // stripe along the tank
  box(0.4, 0.12, 0.5, black, 0, 0.78, 0.22); // rider's seat
  box(0.42, 0.14, 0.34, black, 0, 0.86, 0.6); // passenger seat
  box(0.34, 0.07, 0.5, grey, 0, 0.72, -0.9); // front fender
  for (const x of [-0.16, 0.16]) box(0.1, 0.85, 0.1, black, x, ...forkLeg(0.34, -0.9, 0.85, 0.45)); // fork legs
  // the fairing: wide, on the forks, leaning back with them, a lamp in the middle and one each side
  box(0.9, 0.42, 0.26, grey, 0, 1.12, -0.74, 0.3);
  box(0.92, 0.05, 0.27, red, 0, 1.3, -0.69, -0.3); // stripe along its top edge
  box(0.62, 0.34, 0.03, mat(0x30363f, { transparent: true, opacity: 0.6 }), 0, 1.5, -0.66, 0.3); // dark screen
  drum(0.12, 0.06, mat(0xf2f4f7, { emissive: 0x555555 }), 0, 1.08, -0.9, true); // headlamp
  for (const x of [-0.3, 0.3]) drum(0.07, 0.05, mat(0xf2f4f7, { emissive: 0x444444 }), x, 1.02, -0.86, true); // side lamps
  box(0.86, 0.05, 0.06, black, 0, 1.22, -0.46); // bars behind the fairing
  // long bags, low, with a red line; twin pipes under them
  for (const x of [-0.44, 0.44]) {
    box(0.3, 0.42, 0.9, grey, x, 0.62, 0.74);
    box(0.31, 0.04, 0.9, red, x, 0.5, 0.74);
    box(0.31, 0.06, 0.92, gloss, x, 0.86, 0.74); // lid
    drum(0.06, 1.0, chrome, x * 0.8, 0.26, 0.7, true); // pipe
  }
  box(0.36, 0.14, 0.66, grey, 0, 0.74, 0.82, 0.08); // rear fender between the bags
  // top box with the passenger's backrest in front of it
  box(0.62, 0.32, 0.46, grey, 0, 1.12, 1.02);
  box(0.63, 0.06, 0.47, gloss, 0, 1.31, 1.02);
  box(0.4, 0.3, 0.08, black, 0, 1.18, 0.74, -0.12); // backrest
  box(0.5, 0.05, 0.04, mat(0xff2a2a, { emissive: 0xaa0000 }), 0, 1.0, 1.26); // light bar under the box
  box(0.18, 0.06, 0.04, mat(0xff2a2a, { emissive: 0xaa0000 }), 0, 0.74, 1.2); // tail light
  for (const x of [-0.44, 0.44]) box(0.2, 0.04, 0.04, mat(0xff5a2a, { emissive: 0x882200 }), x, 0.84, 1.2); // lights on the bag ends
  return g;
}

// A sports bike: full fairing in white with blue and red, low screen, bars
// down at the fork tops, a thin tail lifted high over a wide rear tyre.
function buildSport(): THREE.Group {
  const { g, mat, box, drum } = parts();
  const black = mat(0x101114);
  const dark = mat(0x24272d);
  const white = mat(0xf1f3f5);
  const blue = mat(0x1e63c9);
  const red = mat(0xe02b20);
  const titan = mat(0x9a9da3);
  drum(0.31, 0.13, black, 0, 0.31, -0.72); // front tyre
  drum(0.22, 0.14, dark, 0, 0.31, -0.72);
  drum(0.32, 0.22, black, 0, 0.32, 0.7); // wide rear tyre
  drum(0.22, 0.23, dark, 0, 0.32, 0.7);
  box(0.3, 0.36, 0.7, dark, 0, 0.5, 0.0); // engine and frame
  box(0.07, 0.12, 0.62, dark, -0.1, 0.42, 0.42, 0.05); // swingarm
  box(0.07, 0.12, 0.62, dark, 0.1, 0.42, 0.42, 0.05);
  // side fairing panels, white with a blue and a red band
  for (const x of [-0.19, 0.19]) {
    box(0.05, 0.42, 0.8, white, x, 0.58, -0.22, -0.12);
    box(0.055, 0.1, 0.5, blue, x, 0.62, -0.1, -0.12);
    box(0.056, 0.05, 0.4, red, x, 0.53, -0.05, -0.12);
  }
  box(0.38, 0.14, 0.4, black, 0, 0.34, -0.1); // belly pan
  box(0.4, 0.26, 0.42, white, 0, 0.88, -0.64, -0.5); // nose
  box(0.3, 0.18, 0.03, mat(0x2a3038, { transparent: true, opacity: 0.6 }), 0, 1.04, -0.62, 0.75); // low screen
  for (const x of [-0.1, 0.1]) box(0.1, 0.04, 0.03, mat(0xf2f4f7, { emissive: 0x555555 }), x, 0.84, -0.86); // twin lamps
  box(0.4, 0.22, 0.5, white, 0, 0.93, -0.2, -0.1); // tank
  box(0.41, 0.06, 0.3, blue, 0, 1.03, -0.22, -0.1);
  box(0.06, 0.07, 0.3, red, 0, 1.06, -0.2, -0.1); // stripe down the middle
  box(0.3, 0.07, 0.34, black, 0, 0.84, 0.18); // seat
  box(0.24, 0.12, 0.52, white, 0, 0.96, 0.56, 0.3); // tail, rising
  box(0.25, 0.04, 0.3, red, 0, 1.06, 0.66, 0.3);
  box(0.12, 0.05, 0.3, black, 0, 0.82, 0.86, -0.2); // plate hanger
  for (const x of [-0.12, 0.12]) box(0.08, 0.7, 0.08, mat(0xc8a13a), x, ...forkLeg(0.31, -0.72, 0.7, 0.42)); // fork legs, up to the clip-ons
  for (const x of [-0.27, 0.27]) box(0.24, 0.04, 0.06, black, x, 0.96, -0.5, 0); // clip-on bars
  drum(0.075, 0.52, titan, 0.24, 0.46, 0.42, true); // silencer on the right
  box(0.14, 0.04, 0.03, mat(0xff2a2a, { emissive: 0xaa0000 }), 0, 1.1, 0.82); // tail light
  return g;
}

// A naked bike: the sports bike's engine and wheels with nothing over them,
// a wide flat bar, a small lamp, gold forks and a stubby tail.
function buildNaked(): THREE.Group {
  const { g, mat, box, drum } = parts();
  const black = mat(0x101114);
  const dark = mat(0x2a2d33);
  const red = mat(0xd3261c);
  const silver = mat(0xa9afb8);
  const gold = mat(0xc8a13a);
  drum(0.31, 0.13, black, 0, 0.31, -0.74);
  drum(0.22, 0.14, dark, 0, 0.31, -0.74);
  drum(0.32, 0.2, black, 0, 0.32, 0.7);
  drum(0.22, 0.21, dark, 0, 0.32, 0.7);
  box(0.36, 0.38, 0.62, silver, 0, 0.5, -0.04); // engine, in the open
  box(0.3, 0.1, 0.7, dark, 0, 0.72, 0.02); // frame
  box(0.07, 0.12, 0.62, dark, -0.1, 0.42, 0.42, 0.05); // swingarm
  box(0.07, 0.12, 0.62, dark, 0.1, 0.42, 0.42, 0.05);
  for (const x of [-0.21, 0.21]) box(0.05, 0.24, 0.42, red, x, 0.74, -0.34, -0.25); // radiator shrouds
  box(0.42, 0.24, 0.5, red, 0, 0.96, -0.2, -0.1); // tank
  box(0.3, 0.08, 0.36, black, 0, 0.86, 0.2); // seat
  box(0.24, 0.1, 0.42, red, 0, 0.96, 0.52, 0.28); // short tail
  box(0.12, 0.05, 0.3, black, 0, 0.84, 0.8, -0.2); // plate hanger
  for (const x of [-0.12, 0.12]) box(0.08, 0.8, 0.08, gold, x, ...forkLeg(0.31, -0.74, 0.8, 0.42)); // fork legs, up to the bar
  box(0.26, 0.2, 0.14, dark, 0, 0.95, -0.6); // small lamp unit, in front of the fork tops
  drum(0.08, 0.04, mat(0xf2f4f7, { emissive: 0x555555 }), 0, 0.95, -0.68, true);
  box(0.2, 0.03, 0.14, red, 0, 0.72, -0.76); // front fender
  box(0.8, 0.045, 0.05, black, 0, 1.12, -0.44); // wide flat bar
  for (const x of [-0.4, 0.4]) box(0.05, 0.14, 0.05, black, x, 1.2, -0.44); // mirrors
  drum(0.07, 0.4, silver, 0.22, 0.42, 0.34, true); // short silencer
  box(0.14, 0.04, 0.03, mat(0xff2a2a, { emissive: 0xaa0000 }), 0, 1.06, 0.72); // tail light
  return g;
}

function buildAdventure(): THREE.Group {
  const g = new THREE.Group();
  const mat = (color: number, opts: Partial<THREE.MeshLambertMaterialParameters> = {}) => new THREE.MeshLambertMaterial({ color, ...opts });
  const black = mat(0x16181c);
  const dark = mat(0x2c3037);
  const alu = mat(0xa9afb8);
  const gold = mat(0xd4a017);
  const box = (w: number, h: number, l: number, m: THREE.Material, x: number, y: number, z: number, tilt = 0) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), m);
    b.position.set(x, y, z);
    b.rotation.x = tilt;
    g.add(b);
    return b;
  };
  const wheel = (z: number) => {
    const tyre = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.15, 20), black);
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.23, 0.17, 20), gold);
    for (const w of [tyre, rim]) {
      w.rotation.z = Math.PI / 2; // axle across the bike
      w.position.set(0, 0.33, z);
      g.add(w);
    }
  };
  wheel(-0.78);
  wheel(0.76);
  box(0.36, 0.42, 0.95, dark, 0, 0.56, 0); // engine and frame
  box(0.84, 0.17, 0.26, alu, 0, 0.47, -0.12); // boxer cylinders
  box(0.5, 0.3, 0.62, black, 0, 0.98, -0.24); // tank
  box(0.3, 0.1, 0.72, dark, 0, 0.9, 0.42); // seat
  box(0.2, 0.09, 0.42, black, 0, 0.98, -0.82, 0.12); // beak
  box(0.1, 0.85, 0.1, alu, -0.11, ...forkLeg(0.33, -0.78, 0.85, 0.45)); // fork legs
  box(0.1, 0.85, 0.1, alu, 0.11, ...forkLeg(0.33, -0.78, 0.85, 0.45));
  box(0.86, 0.05, 0.06, dark, 0, 1.17, -0.44); // handlebar
  box(0.42, 0.46, 0.03, mat(0x9fb4c8, { transparent: true, opacity: 0.55 }), 0, 1.38, -0.6, 0.35); // screen
  // luggage: two side boxes and a top box, each with a lighter lid
  for (const x of [-0.45, 0.45]) {
    box(0.28, 0.4, 0.52, dark, x, 0.72, 0.72);
    box(0.29, 0.04, 0.53, alu, x, 0.94, 0.72);
  }
  box(0.46, 0.3, 0.42, dark, 0, 1.12, 0.92);
  box(0.47, 0.04, 0.43, alu, 0, 1.29, 0.92);
  box(0.2, 0.07, 0.04, mat(0xff2a2a, { emissive: 0xaa0000 }), 0, 0.86, 1.02); // tail light
  return g;
}

// One model by its kind, for the garage previews (components/BikeModel.tsx).
export const BIKE_KINDS = ['adventure', 'tourer', 'cruiser', 'sport', 'naked'] as const;
export function buildBikeModel(kind: string): THREE.Group {
  return kind === 'cruiser' ? buildCruiser() : kind === 'tourer' ? buildTourer() : kind === 'sport' ? buildSport() : kind === 'naked' ? buildNaked() : buildAdventure();
}

const BIKE_LENGTH = 2.2;

export function createBikeLayer(id = 'rider-bike') {
  let map: maplibregl.Map | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  // one model per kind of bike; the bike profile says which is shown
  const models: Record<string, THREE.Group> = { adventure: buildAdventure(), cruiser: buildCruiser(), tourer: buildTourer(), sport: buildSport(), naked: buildNaked() };
  for (const m of Object.values(models)) scene.add(m);
  scene.add(new THREE.AmbientLight(0xffffff, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(0.4, 1, 0.6);
  scene.add(sun);
  const state = { pos: [0, 0] as LonLat, dir: 0, scale: 1, shown: false };

  const layer: maplibregl.CustomLayerInterface = {
    id,
    type: 'custom',
    renderingMode: '3d',
    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
    },
    onRemove() {
      renderer?.dispose();
      renderer = null;
      map = null;
    },
    render(_gl, args) {
      if (!renderer || !state.shown) return;
      // With the 3D ground on, the bike stands on it: at sea level it would be
      // buried under the hills and never seen.
      const at = maplibregl.MercatorCoordinate.fromLngLat(state.pos, map?.queryTerrainElevation(state.pos) ?? 0);
      const s = at.meterInMercatorCoordinateUnits() * state.scale;
      // model: y up, front to -z  ->  map: x east, y south, z up
      const local = new THREE.Matrix4()
        .makeTranslation(at.x, at.y, at.z)
        .scale(new THREE.Vector3(s, -s, s))
        .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2))
        .multiply(new THREE.Matrix4().makeRotationY((-state.dir * Math.PI) / 180));
      camera.projectionMatrix = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]).multiply(local);
      renderer.resetState();
      renderer.render(scene, camera);
    },
  };

  return {
    layer,
    // `lengthPx`: how long the bike should at least look on screen. Far out
    // it is drawn larger than life, or it would be a dot.
    set(pos: LonLat, dir: number, lengthPx: number, kind = 'adventure') {
      for (const [k, m] of Object.entries(models)) m.visible = k === (kind in models ? kind : 'adventure');
      state.pos = pos;
      state.dir = dir;
      state.shown = true;
      if (map) {
        const metresPerPx = (78271.5 * Math.cos((pos[1] * Math.PI) / 180)) / 2 ** map.getZoom();
        state.scale = Math.max(1.4, (lengthPx * metresPerPx) / BIKE_LENGTH);
        map.triggerRepaint();
      }
    },
    hide() {
      state.shown = false;
      map?.triggerRepaint();
    },
  };
}
