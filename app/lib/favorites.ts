// Saved routes and places: the shapes, shared by the app, the server store
// (lib/store.ts) and the MCP. They used to live in the browser; the load
// functions here only read that old copy so it can be moved to the server.
import type { IronPlan } from './ironbutt';
import type { RouteStop } from './plan';
import type { FuelPlan, Poi } from './pois';
import type { Weights } from './model';
import type { Step } from './routing';

type LonLat = [number, number];

export type SavedPlace = { id: string; name: string; detail: string; point: LonLat };
// The rider's home is the saved place with this id: one per rider, replaced when set again.
export const HOME_ID = 'myhome';
export type SavedRoute = {
  id: string;
  name: string;
  savedAt: string;
  // The choices that produced the route, so the screen shows them again.
  mode: 'round' | 'ab';
  start: LonLat;
  end: { name: string; detail: string; point: LonLat } | null;
  weights: Weights;
  gravel: boolean;
  targetBy: 'hours' | 'km';
  hours: number;
  km: number;
  seed: number;
  // The route itself, exactly as saved. Loops are not reproducible from the
  // choices alone once the map data is updated.
  route: {
    coords: LonLat[];
    km: number;
    hours: number;
    repeatedKm: number;
    bbox: number[];
    roads?: { ref: string; km: number }[];
    steps?: Step[]; // turns for navigation; routes saved before 2026-12-02 have none
    ironbutt?: IronPlan; // the receipt stops and schedule of an Iron Butt ride
    exact?: boolean; // an imported track kept as drawn: ridden without rerouting
    // Made from a file the rider imported. Such a line may be someone else's
    // work (a trail's download terms, for one): it must never be shared on.
    imported?: boolean;
    // Kept with the route so it opens with what it was planned with (routes saved before 2026-12-13 have none):
    fuel?: FuelPlan & { planKm: number }; // the fuel stops for the bike it was planned for
    pois?: Poi[]; // places along it: fuel, cafes, sights
    stops?: RouteStop[]; // the stops the rider added
    scenery?: number | null; // average scenery score 0..10
    limits?: [number, number, number][]; // signed speed limits, [from km, to km, km/h]
  };
};

const ROUTES = 'motonav.routes';
const PLACES = 'motonav.places';

function read<T>(key: string): T[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// About 1 m precision; a third of the size of full coordinates.
export const trimCoords = (coords: LonLat[]): LonLat[] =>
  coords.map(([lon, lat]) => [Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5]);

export const loadRoutes = () => read<SavedRoute>(ROUTES);
export const loadPlaces = () => read<SavedPlace>(PLACES);
