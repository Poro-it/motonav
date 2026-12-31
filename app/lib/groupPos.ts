// Group-ride positions: the latest one per rider, in this process's memory only.
//
// Several copies of the app (APP_COPIES > 1) each hold the same positions: a
// copy that gets one tells the others through Postgres LISTEN/NOTIFY, and
// every copy keeps it in its own memory. Positions are never written to a
// table. With one copy (the default) nothing is sent anywhere.
//
// A copy that starts (or loses the channel for a moment) misses what was sent
// meanwhile; the phones send again within seconds, so that heals by itself.
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { hasDatabase, q } from './db';

export type Pos = { lon: number; lat: number; heading: number | null; speed: number | null; at: number };
type Msg = { c: string; op: 'set'; ride: string; who: string; pos: Pos } | { c: string; op: 'del'; ride: string; who: string } | { c: string; op: 'end'; ride: string };

const CHANNEL = 'mn_group_pos';
const copies = () => Math.max(1, Number(process.env.APP_COPIES) || 1);

// kept on globalThis so a hot reload in development does not lose them
const store = globalThis as unknown as { mnGroupPos?: Map<string, Map<string, Pos>>; mnGroupPosListen?: { me: string; client: Client | null; on: boolean } };
export const positions = (store.mnGroupPos ??= new Map());
const listen = (store.mnGroupPosListen ??= { me: randomBytes(6).toString('hex'), client: null, on: false });

function apply(m: Msg) {
  if (m.op === 'end') return void positions.delete(m.ride);
  if (m.op === 'del') return void positions.get(m.ride)?.delete(m.who);
  let at = positions.get(m.ride);
  if (!at) positions.set(m.ride, (at = new Map()));
  // two copies may each hold a newer one for a moment: the newest wins
  const had = at.get(m.who);
  if (!had || had.at <= m.pos.at) at.set(m.who, m.pos);
}

function tell(m: Msg) {
  apply(m);
  if (copies() > 1 && hasDatabase()) void q(`SELECT pg_notify($1, $2)`, [CHANNEL, JSON.stringify(m)]).catch(() => {});
}

export const putPos = (ride: string, who: string, pos: Pos) => tell({ c: listen.me, op: 'set', ride, who, pos });
export const dropPos = (ride: string, who: string) => tell({ c: listen.me, op: 'del', ride, who });
export const endPos = (ride: string) => tell({ c: listen.me, op: 'end', ride });

// Hears the other copies. Started once when the server starts (instrumentation.ts); comes back by itself after a break.
export function listenForPositions() {
  if (listen.on || copies() <= 1 || !hasDatabase()) return;
  listen.on = true;
  const connect = async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    const again = () => {
      if (listen.client !== client) return;
      listen.client = null;
      client.end().catch(() => {});
      setTimeout(() => void connect(), 5000).unref?.();
    };
    client.on('error', again);
    client.on('end', again);
    client.on('notification', (n) => {
      if (n.channel !== CHANNEL || !n.payload) return;
      try {
        const m = JSON.parse(n.payload) as Msg;
        if (m.c !== listen.me) apply(m);
      } catch {
        // not ours: left alone
      }
    });
    listen.client = client;
    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
    } catch {
      again();
    }
  };
  void connect();
}
