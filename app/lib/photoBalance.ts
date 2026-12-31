// Each survey's aerial photos have their own colour: the EU overview dark and
// blue-green, Portugal blue-grey, Spain yellow, Luxembourg and the Netherlands
// light, Poland and Czechia dark. Side by side at a border that shows as a
// patchwork. Each colour channel of each survey is put through a straight line
// (gain, offset) that brings it to one common look, the white balance included.
//
// How it was fitted (2026-12-15): 12 tiles per survey at three rural spots, at
// zoom 9 and zoom 13, against the EU overview of the same spots. The overview is
// one satellite everywhere, so it tells real land (dry Spain is brighter) from
// a survey's own cast; each survey is moved to where the overview says its land
// should be. Contrast changes are halved: 12 tiles are a small sample.
//
// Used in the browser on the photos read straight from a survey (lib/cutWhite.ts)
// and on the server for the overview (app/api/sat/eu).

// [red gain, red offset, green gain, green offset, blue gain, blue offset]; offsets in 0-255
type Line = [number, number, number, number, number, number];
const BALANCE: Record<string, { 9: Line; 13: Line }> = {
  eu: { 9: [1.51, 21, 1.6, -1, 1.6, 1], 13: [1.6, 28, 1.6, 4, 1.6, 5] },
  ee: { 9: [1, -5.1, 0.96, -3.4, 1.07, -3.62], 13: [1.17, -23.72, 1.18, -21.85, 1.18, -7.39] },
  // Spain less yellow than the overview says (Sami 2026-12-15): about 140/136/116 out at zoom 9, 132/128/108 at 13
  es: { 9: [0.9, -4.9, 0.95, -0.8, 1.05, 3.65], 13: [0.92, -3.2, 0.97, -2, 1.05, 6.15] },
  pt: { 9: [1.07, 9.08, 1.1, -4.39, 1.18, -26.18], 13: [1.12, -0.61, 1.09, -5.45, 1.05, -15.13] },
  fr: { 9: [0.88, 21.94, 0.93, 14.73, 0.89, 21.98], 13: [1.07, -4.94, 1.07, -4.19, 1.03, -7.42] },
  be: { 9: [0.94, 8.01, 0.93, 11.56, 0.91, 6.29], 13: [0.92, 14.28, 0.89, 17.33, 0.88, 11.39] },
  nl: { 9: [1.03, -17.26, 1.01, -8.88, 1, -9], 13: [1.18, -26.47, 1.18, -24.21, 1.09, -12.76] },
  lu: { 9: [0.88, -12.8, 0.88, -6.53, 0.88, -4.81], 13: [0.99, -6.9, 0.93, 1.1, 0.88, 9.61] },
  ch: { 9: [1.01, -3.08, 1, -3.4, 0.99, 2.8], 13: [1.15, -13.94, 1.08, -11.81, 1.02, 6.8] },
  at: { 9: [1.04, -7.16, 1.05, -6.1, 1.05, -7.31], 13: [0.99, -0.59, 0.95, 3.78, 0.91, 3.18] },
  cz: { 9: [1.09, 3.05, 1.18, -4.06, 1.18, -3.97], 13: [1, 18.5, 1, 15.7, 1, 12.6] },
  pl: { 9: [0.88, 26.88, 0.88, 27.11, 0.88, 21.05], 13: [0.98, -3.52, 0.93, 2.68, 0.94, -3.17] },
};

// Which survey a tile address belongs to.
const HOSTS: [string, string][] = [
  ['maaamet.ee', 'ee'],
  ['ign.es', 'es'],
  ['dgterritorio.gov.pt', 'pt'],
  ['geopf.fr', 'fr'],
  ['ngi.be', 'be'],
  ['pdok.nl', 'nl'],
  ['geoportail.lu', 'lu'],
  ['geo.admin.ch', 'ch'],
  ['wien.gv.at', 'at'],
  ['cuzk.gov.cz', 'cz'],
  ['geoportal.gov.pl', 'pl'],
];
export const surveyOf = (url: string) => HOSTS.find(([h]) => url.includes(h))?.[1] ?? null;

// The line for a survey at map zoom `z`: zoom 9 and out, zoom 13 and in, a blend between.
export function balanceFor(survey: string | null, z: number): Line | null {
  const b = survey ? BALANCE[survey] : undefined;
  if (!b) return null;
  const t = Math.min(1, Math.max(0, (z - 9) / 4));
  return b[9].map((v, i) => v + (b[13][i] - v) * t) as Line;
}

// RGBA pixels, changed in place.
export function balancePixels(data: Uint8Array | Uint8ClampedArray, line: Line) {
  const lut = [0, 1, 2].map((c) => {
    const t = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) t[v] = Math.round(line[c * 2] * v + line[c * 2 + 1]);
    return t;
  });
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[0][data[i]];
    data[i + 1] = lut[1][data[i + 1]];
    data[i + 2] = lut[2][data[i + 2]];
  }
}
