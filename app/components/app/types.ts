// The shapes the planner screen works with (moved out of App.tsx).
import type { Weights } from '@/lib/model';
import type { Step } from '@/lib/nav';
import type { IronPlan } from '@/lib/ironbutt';
import type { RouteEvent } from '@/lib/roadEventsOn';

export type LonLat = [number, number];
export type Shun = { toll: boolean; ferries: boolean; motorways: boolean; main: boolean; closures: boolean; ridden: boolean };
export type Route = {
  coords: LonLat[];
  km: number;
  hours: number;
  repeatedKm: number;
  bbox: number[];
  roads?: { ref: string; km: number }[];
  scenery?: number | null; // average scenery score 0..10
  steps?: Step[];
  stops?: (Added & { alongKm: number })[];
  pois?: Poi[];
  fuel?: { stops: (Poi & { sinceLastKm: number })[]; warning: string | null; planKm: number };
  ironbutt?: IronPlan;
  ferries?: FerryLeg[]; // boats with a timetable on the way
  walkM?: number; // the road ends this far from the destination: the rest is on foot
  unpaved?: [number, number][]; // stretches off the tarmac, as km from the start
  limits?: [number, number, number][]; // signed speed limits, as [from km, to km, km/h]
  followedPct?: number; // made from an imported track: how much of it the roads follow
  exact?: boolean; // the imported track itself, as drawn, not put on roads
  events?: RouteEvent[]; // what the road authorities report on the route (on trial, admins)
  wentRound?: number; // closed roads this plan was led round
  imported?: boolean; // a saved route that came from an imported file
};
// One line of the Iron Butt ride log: what the certificate application asks for at each stop.
export type LogEntry = { at: string; zone: string; place: string; lat: number; lon: number; routeKm: number; odometer: number | null; ride: string };
// A timetabled boat on a route (lib/ferries.ts).
export type FerryLeg = { from: string; to: string; operator: string; minutes: number; rideH: number; alongKm: number; sailings: Record<string, number[]>; until: string };
// A stop the rider put into the route.
export type Added = { name: string; kind: string; lon: number; lat: number };
export type RouteSummary = { id: string; name: string; savedAt: string; mode: 'round' | 'ab'; km: number; hours: number };
// names: a sight's own name in other languages (Wikidata); local: its name on the spot, kept when `name` shows a translation
export type Poi = { kind: string; name: string; lon: number; lat: number; alongKm: number; offKm: number; open24?: boolean; names?: Record<string, string>; local?: string };
export type Bike = {
  id: string;
  name: string;
  rangeKm: number;
  fastRangeKm: number | null; // range at about 140 km/h, when it is clearly shorter
  reservePct: number;
  gravel: boolean;
  cursor: 'adventure' | 'cruiser' | 'tourer' | 'sport' | 'naked' | 'arrow'; // what marks you on the map while riding
};
export type MapKind = 'map' | 'sat';
export type Place = { name: string; detail: string; point: LonLat };
export type Mode = 'round' | 'ab';
// The signed-in rider, as /api/me answers.
export type Me = { email: string; name: string; signedIn: boolean; admin?: boolean; satFi?: boolean; satDk?: boolean };
// The name dialog: saving the route on screen, or a place.
export type Naming = { kind: 'route' | 'place'; name: string; point?: LonLat; detail?: string };
// The feedback sheet: what is typed, and what became of the last send.
export type Feedback = { kind: 'bug' | 'feature'; text: string; sent: string };
// The choices a route was planned from, kept with a ride on the phone so it can be shown again.
export type KeptChoices = {
  mode: Mode;
  start: LonLat;
  end: Place | null;
  weights: Weights;
  gravel: boolean;
  targetBy: 'hours' | 'km';
  hours: number;
  km: number;
  seed: number;
  iron?: string;
};
