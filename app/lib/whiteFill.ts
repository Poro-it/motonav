// Photo tiles that are white where the survey has no picture (the sea beyond
// the coast, the land beyond the border): that white is made see-through, so
// the map below shows instead of a white patch. Only white that reaches the
// tile's edge is taken, filled inward from the border, so a white roof in the
// middle of a town stays. Runs on the server (lib/whiteEdge.ts) and in the
// browser (lib/cutWhite.ts).

// JPEG leaves the empty part a little off pure white.
const WHITE = 246;
// The photo fades into the white over a pixel or two: that pale rim goes too.
const RIM = 200;
// Fewer white pixels than this at the edge is a bright roof or road, not a hole.
const MIN_PIXELS = 400;

// `data` is RGBA, changed in place. Returns 'cut' when white was cleared,
// 'blank' when nothing but white is in the tile, null when it is left as it came.
export function clearWhite(data: Uint8Array | Uint8ClampedArray, w: number, h: number): 'cut' | 'blank' | null {
  const white = (p: number) => data[p * 4] >= WHITE && data[p * 4 + 1] >= WHITE && data[p * 4 + 2] >= WHITE;
  const seen = new Uint8Array(w * h);
  const todo: number[] = [];
  const take = (p: number) => {
    if (!seen[p] && white(p)) {
      seen[p] = 1;
      todo.push(p);
    }
  };
  for (let x = 0; x < w; x++) {
    take(x);
    take((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    take(y * w);
    take(y * w + w - 1);
  }
  if (!todo.length) return null;
  let cleared = 0;
  while (todo.length) {
    const p = todo.pop()!;
    cleared++;
    const x = p % w;
    if (x > 0) take(p - 1);
    if (x < w - 1) take(p + 1);
    if (p >= w) take(p - w);
    if (p < w * (h - 1)) take(p + w);
  }
  if (cleared < MIN_PIXELS) return null;
  if (cleared > w * h - 16) return 'blank'; // a small country far out is still a few hundred pixels
  const pale = (p: number) => data[p * 4] >= RIM && data[p * 4 + 1] >= RIM && data[p * 4 + 2] >= RIM;
  for (let pass = 0; pass < 2; pass++) {
    const rim: number[] = [];
    for (let p = 0; p < w * h; p++) {
      if (seen[p] || !pale(p)) continue;
      const x = p % w;
      if ((x > 0 && seen[p - 1]) || (x < w - 1 && seen[p + 1]) || (p >= w && seen[p - w]) || (p < w * (h - 1) && seen[p + w])) rim.push(p);
    }
    for (const p of rim) seen[p] = 1;
  }
  for (let p = 0; p < w * h; p++) if (seen[p]) data[p * 4 + 3] = 0;
  return 'cut';
}
