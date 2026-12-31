import { beforeEach, describe, expect, it, vi } from 'vitest';
import { heightProfile } from '../heights';
import { measure, type LonLat } from '../nav';

// The height tiles are faked: fetch, createImageBitmap and OffscreenCanvas
// hand back a Terrarium tile whose heights come from `ground(lon, lat)`.
let ground: (lon: number, lat: number) => number = () => 0;
let tileOk = () => true;

function terrarium(url: string) {
  const [z, x, y] = url.split('/').slice(-3).map((s) => parseInt(s, 10));
  const size = 256;
  const n = 2 ** z;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let py = 0; py < size; py++)
    for (let px = 0; px < size; px++) {
      const lon = ((x + (px + 0.5) / size) / n) * 360 - 180;
      const t = Math.PI * (1 - (2 * (y + (py + 0.5) / size)) / n);
      const lat = (Math.atan(Math.sinh(t)) * 180) / Math.PI;
      const v = Math.round((ground(lon, lat) + 32768) * 256);
      const o = (py * size + px) * 4;
      data[o] = Math.floor(v / 65536);
      data[o + 1] = Math.floor(v / 256) % 256;
      data[o + 2] = v % 256;
      data[o + 3] = 255;
    }
  return { width: size, height: size, data };
}

beforeEach(() => {
  ground = () => 0;
  tileOk = () => true;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: tileOk(), blob: async () => url })));
  vi.stubGlobal('createImageBitmap', vi.fn(async (url: string) => ({ width: 256, height: 256, url, close() {} })));
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      private img: { url: string } | null = null;
      getContext() {
        return {
          drawImage: (img: { url: string }) => (this.img = img),
          getImageData: () => terrarium(this.img!.url),
        };
      }
    },
  );
});

// `km` east from 24 E, 59 N
const east = (km: number): LonLat[] => Array.from({ length: 51 }, (_, i) => [24 + (km * i) / 50 / (111.32 * Math.cos((59 * Math.PI) / 180)), 59]);
const signal = () => new AbortController().signal;

describe('heightProfile', () => {
  it('gives no climb on flat ground', async () => {
    ground = () => 100;
    const line = east(10);
    const p = (await heightProfile(line, measure(line), signal()))!;
    expect(p.climb).toBe(0);
    expect(p.descent).toBe(0);
    expect(new Set(p.m)).toEqual(new Set([100]));
    expect(p.km[0]).toBe(0);
    expect(p.km.at(-1)).toBeCloseTo(10, 5);
  });

  it('counts a steady climb', async () => {
    ground = (lon) => (lon - 24) * 2000; // about 350 m over the 10 km
    const line = east(10);
    const p = (await heightProfile(line, measure(line), signal()))!;
    expect(p.climb).toBeGreaterThan(320);
    expect(p.climb).toBeLessThan(360);
    expect(p.descent).toBe(0);
    expect(p.low.km).toBe(0);
    expect(p.top.km).toBeCloseTo(10, 5);
  });

  it('does not count forest edges as climbing', async () => {
    // a 15 m step every ~150 m on flat ground
    ground = (lon) => 100 + (Math.floor((lon - 24) * 400) % 2) * 15;
    const line = east(10);
    const p = (await heightProfile(line, measure(line), signal()))!;
    expect(p.climb).toBeLessThan(20);
    expect(p.descent).toBeLessThan(20);
  });

  it('reads the sea as 0 m, not the sea floor', async () => {
    ground = () => -40;
    const line = east(5);
    const p = (await heightProfile(line, measure(line), signal()))!;
    expect(p.top.m).toBe(0);
    expect(p.low.m).toBe(0);
  });

  it('draws no more than 600 points', async () => {
    const line = east(60);
    const p = (await heightProfile(line, measure(line), signal()))!;
    expect(p.km.length).toBeLessThanOrEqual(601);
    expect(p.km.length).toBe(p.m.length);
  });

  it('gives null when the tiles cannot be had', async () => {
    tileOk = () => false;
    const line = east(10);
    expect(await heightProfile(line, measure(line), signal())).toBeNull();
  });

  it('gives null when stopped, or for a line with no length', async () => {
    const stop = new AbortController();
    stop.abort();
    const line = east(10);
    expect(await heightProfile(line, measure(line), stop.signal)).toBeNull();
    expect(await heightProfile([line[0]], [0], signal())).toBeNull();
    expect(await heightProfile([line[0], line[0]], [0, 0], signal())).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
