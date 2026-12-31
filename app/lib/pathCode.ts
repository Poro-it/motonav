// A line of [lon, lat] points as a short text: the encoded polyline format
// (precision 5, about 1 m), latitude first as the format has it. Used to
// send the loops a rider has already seen with an "Another loop" request.
export type LonLat = [number, number];

export function encodePath(points: LonLat[]): string {
  let out = '';
  let lastLat = 0;
  let lastLon = 0;
  const put = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    while (n >= 0x20) {
      out += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    out += String.fromCharCode(n + 63);
  };
  for (const [lon, lat] of points) {
    const la = Math.round(lat * 1e5);
    const lo = Math.round(lon * 1e5);
    put(la - lastLat);
    put(lo - lastLon);
    lastLat = la;
    lastLon = lo;
  }
  return out;
}

// Stops at `max` points or at anything malformed; never throws.
export function decodePath(text: string, max = 20000): LonLat[] {
  const out: LonLat[] = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const take = (): number | null => {
    let shift = 0;
    let n = 0;
    for (;;) {
      if (i >= text.length || shift > 30) return null;
      const b = text.charCodeAt(i++) - 63;
      if (b < 0 || b > 63) return null;
      n |= (b & 0x1f) << shift;
      shift += 5;
      if (b < 0x20) break;
    }
    return n & 1 ? ~(n >> 1) : n >> 1;
  };
  while (i < text.length && out.length < max) {
    const dLat = take();
    const dLon = take();
    if (dLat == null || dLon == null) break;
    lat += dLat;
    lon += dLon;
    if (Math.abs(lat) > 9e6 || Math.abs(lon) > 18e6) break;
    out.push([lon / 1e5, lat / 1e5]);
  }
  return out;
}

// Every `stepKm` along the line, for a smaller request (corners of a
// winding road are kept close enough at 100 m).
export function thinPath(points: LonLat[], stepKm = 0.1): LonLat[] {
  if (points.length < 3) return points.slice();
  const out: LonLat[] = [points[0]];
  let since = 0;
  for (let n = 1; n < points.length; n++) {
    const [a, b] = [points[n - 1], points[n]];
    const dx = (b[0] - a[0]) * 111.32 * Math.cos((a[1] * Math.PI) / 180);
    const dy = (b[1] - a[1]) * 110.57;
    since += Math.hypot(dx, dy);
    if (since >= stepKm) {
      out.push(b);
      since = 0;
    }
  }
  if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}
