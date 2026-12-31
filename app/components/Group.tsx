'use client';

// Friends and group rides: the Friends screen, the question when a friend
// starts a ride, the chip that says a ride is on, and the other riders on the
// map. The server side and the rules for positions are in lib/group.ts.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import * as maplibregl from 'maplibre-gl';
import { t } from '@/lib/i18n';
import { routeIndex } from '@/lib/roadEventsOn';
import { useLayer } from '@/lib/useLayer';

type Friend = { id: string; name: string };
type Member = { id: string; name: string; state: 'asked' | 'in' | 'no' | 'left'; leader: boolean; fallen?: { ago: number; lon: number; lat: number }; pos: { lon: number; lat: number; heading: number | null; speed: number | null; ago: number } | null };
type State = {
  ride: { id: string; you: string; follow: string | null; leader: boolean; leaderName: string; hasRoute: boolean; members: Member[] } | null;
  asks: { id: string; leaderName: string; riders: number }[];
};
const QR_MS = 10 * 60 * 1000; // a friend code is good for ten minutes (lib/group.ts)
const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const km = (a: [number, number], b: [number, number]) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b[1] - a[1]) * r) / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(((b[0] - a[0]) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
const far = (d: number) => (d < 1 ? `${Math.round(d * 100) * 10} m` : `${d < 10 ? d.toFixed(1) : Math.round(d)} km`);
const age = (s: number) => (s < 90 ? '' : s < 3600 ? t('{n} min ago', { n: Math.round(s / 60) }) : t('over an hour ago'));

export default function Group<R>({ map, mapReady, riding, open, onClose, onOpen, route, line, onRoute, flash, say }: {
  map: RefObject<maplibregl.Map | null>;
  mapReady: boolean;
  riding: boolean;
  open: boolean;
  onClose: () => void;
  onOpen: () => void;
  route: R | null; // the route on the map: shared when a ride is started
  onRoute: (r: R) => void; // a ride was joined: its route goes on the map
  flash: (text: string) => void;
  say: (text: string, urgent?: boolean) => void;
  line?: [number, number][] | null; // the route on the map as a line: how far behind a rider is, is measured along it
}) {
  const [state, setState] = useState<State>({ ride: null, asks: [] });
  const [friends, setFriends] = useState<Friend[]>([]);
  const [asks, setAsks] = useState<Friend[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [qr, setQr] = useState<{ url: string; qr: string; until: number } | null>(null);
  // The friend code is good for ten minutes: the time left is shown, and a run-out code is not left on screen as if it worked.
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!qr) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [qr]);
  const qrLeft = qr ? Math.max(0, Math.round((qr.until - (now || qr.until - QR_MS)) / 1000)) : 0;
  const [email, setEmail] = useState('');
  // A message goes beside the control that caused it (`at`), not to the top of a long sheet; `ok` is a success, not a warning.
  const [note, setNoteState] = useState<{ text: string; at: string; ok: boolean }>({ text: '', at: '', ok: false });
  const where = useRef('top');
  const setNote = (text: string, ok = false) => setNoteState({ text, at: where.current, ok });
  const noteHere = (at: string) =>
    note.text && note.at === at ? (
      <p className={note.ok ? 'note' : 'note warn'} role={note.ok ? 'status' : 'alert'}>
        {note.text}
      </p>
    ) : null;
  const [busy, setBusy] = useState(false);
  // Things that cannot be taken back (ending the ride, removing a rider or a friend) need a second tap within a few seconds.
  const [sure, setSure] = useState('');
  useEffect(() => {
    if (!sure) return;
    const id = setTimeout(() => setSure(''), 5000);
    return () => clearTimeout(id);
  }, [sure]);
  const twice = (key: string, go: () => void) => () => {
    if (sure !== key) return setSure(key);
    setSure('');
    go();
  };
  const here = useRef<{ lon: number; lat: number; heading: number | null; speed: number | null } | null>(null);
  const leftMyself = useRef(false); // I left or ended the ride myself: no need to tell me it ended
  const [mine, setMine] = useState<[number, number] | null>(null);
  const inRide = !!state.ride;
  // the sheet closes with Back and Escape, keeps Tab inside and gives the focus back on close
  const sheetRef = useLayer(open, onClose);

  const loadFriends = useCallback(async () => {
    try {
      const res = await fetch('/api/friends');
      if (!res.ok) return;
      const d = await res.json();
      setFriends(d.friends ?? []);
      setAsks(d.asks ?? []);
    } catch {
      /* no signal: the list stays as it was */
    }
  }, []);

  // A friend's QR was scanned: the link opened the app with ?friend=<code>.
  useEffect(() => {
    const url = new URL(location.href);
    const code = url.searchParams.get('friend');
    if (!code) return void loadFriends();
    url.searchParams.delete('friend');
    history.replaceState(null, '', url);
    (async () => {
      try {
        const res = await post('/api/friends', { action: 'pair', code });
        const d = await res.json().catch(() => ({}));
        flash(res.ok ? t('You and {name} are now friends', { name: d.name }) : (d.error ?? t('That did not work. Try again in a minute.')));
      } catch {
        flash(t('No connection. Scan the code again when you have signal.'));
      }
      void loadFriends();
    })();
  }, [loadFriends, flash]);
  useEffect(() => {
    if (open) void loadFriends();
  }, [open, loadFriends]);

  // The ride: asked for every 30 s, and every 5 s with my position while I am in one.
  const tick = useCallback(async () => {
    if (document.hidden && !here.current) return;
    try {
      const res = inRide && here.current ? await post('/api/group', { action: 'pos', ...here.current }) : await fetch('/api/group');
      if (res.ok) setState(await res.json());
    } catch {
      /* no signal: the others stay where they were last seen */
    }
  }, [inRide]);
  useEffect(() => {
    void tick();
    const id = setInterval(tick, inRide ? 5000 : 30000);
    return () => clearInterval(id);
  }, [tick, inRide]);
  // My own position is read only while I am in a ride.
  useEffect(() => {
    if (!inRide || !navigator.geolocation) return;
    const id = navigator.geolocation.watchPosition(
      (p) => {
        here.current = { lon: p.coords.longitude, lat: p.coords.latitude, heading: p.coords.heading != null && !Number.isNaN(p.coords.heading) ? p.coords.heading : null, speed: p.coords.speed != null && p.coords.speed >= 0 ? p.coords.speed : null };
        setMine([p.coords.longitude, p.coords.latitude]);
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 5000 },
    );
    return () => {
      navigator.geolocation.clearWatch(id);
      here.current = null;
    };
  }, [inRide]);

  // The other riders on the map.
  const marks = useRef(new Map<string, { marker: maplibregl.Marker; el: HTMLDivElement }>());
  const sayRef = useRef(say);
  sayRef.current = say;
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    const seen = new Set<string>();
    for (const r of state.ride?.members ?? []) {
      if (r.id === state.ride!.you || r.state !== 'in') continue;
      // a fallen rider is shown where the phone felt the impact, also when no position comes any more
      const at = r.fallen ?? r.pos;
      if (!at) continue;
      seen.add(r.id);
      let mark = marks.current.get(r.id);
      if (!mark) {
        const el = document.createElement('div');
        el.className = 'group-rider';
        mark = { el, marker: new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([at.lon, at.lat]).addTo(m) };
        marks.current.set(r.id, mark);
      }
      mark.marker.setLngLat([at.lon, at.lat]);
      const old = r.fallen || !r.pos ? '' : age(r.pos.ago);
      mark.el.textContent = r.fallen ? t('{name} may have fallen', { name: r.name }) : old ? `${r.name}, ${old}` : r.name;
      mark.el.classList.toggle('old', !!old);
      mark.el.classList.toggle('fallen', !!r.fallen);
    }
    for (const [id, mark] of marks.current)
      if (!seen.has(id)) {
        mark.marker.remove();
        marks.current.delete(id);
      }
  }, [state, mapReady, map]);
  useEffect(() => () => marks.current.forEach((x) => x.marker.remove()), []);

  // Everyone in the ride is told when a rider gets separated: more than 500 m from the nearest other rider,
  // seen at two updates in a row so one GPS jump does not count. Said again for every further km, and when they are back
  // within 300 m. Also told: a rider who leaves the route or sends no position for three minutes.
  // Distance is measured along the route when both riders are on it (a rider across a bend is not close), else as the crow flies.
  const along = useRef<{ line: unknown; index: ReturnType<typeof routeIndex> | null }>({ line: null, index: null });
  const apart = useRef(new Map<string, { over: number; step: number; off: boolean; quiet: boolean }>());
  useEffect(() => {
    const ride = state.ride;
    if (!ride || !mine) {
      apart.current.clear();
      return;
    }
    if (along.current.line !== line) along.current = { line, index: line && line.length > 1 ? routeIndex(line) : null };
    const index = along.current.index;
    // everyone with a position; mine is the one from my own GPS, the freshest there is
    const pts = ride.members
      .filter((r) => r.state === 'in' && !r.fallen && (r.id === ride.you || (r.pos && r.pos.ago < 180)))
      .map((r) => {
        const p: [number, number] = r.id === ride.you ? mine : [r.pos!.lon, r.pos!.lat];
        return { r, p, at: index?.near(p, 500) ?? null };
      });
    const gap = (a: (typeof pts)[number], b: (typeof pts)[number]) => {
      const crow = km(a.p, b.p);
      // on a round trip the start and the end meet: there the line's km would be the whole ride apart
      if (index && a.at && b.at && Math.abs(a.at.km - b.at.km) < index.totalKm / 2) return Math.max(crow, Math.abs(a.at.km - b.at.km));
      return crow;
    };
    const tell = (text: string) => {
      flash(text);
      sayRef.current(text, true);
    };
    const keep = new Set<string>();
    for (const r of ride.members) {
      if (r.state !== 'in' || r.fallen) continue;
      const me = r.id === ride.you;
      if (!me && !r.pos) continue;
      keep.add(r.id);
      const was = apart.current.get(r.id) ?? { over: 0, step: 0, off: false, quiet: false };
      const now = { ...was };
      now.quiet = !me && r.pos!.ago >= 180;
      if (now.quiet && !was.quiet) tell(t('No position from {name} for {n} minutes.', { name: r.name, n: Math.round(r.pos!.ago / 60) }));
      const mineAt = pts.find((x) => x.r.id === r.id);
      if (!now.quiet && mineAt) {
        now.off = !!index && !mineAt.at;
        if (now.off !== was.off) tell(me ? (now.off ? t('You have left the route.') : t('You are back on the route.')) : now.off ? t('{name} has left the route.', { name: r.name }) : t('{name} is back on the route.', { name: r.name }));
        const others = pts.filter((x) => x.r.id !== r.id);
        // two riders: one line about the other one is enough
        if (others.length && !(me && pts.length === 2)) {
          const d = Math.min(...others.map((x) => gap(mineAt, x)));
          now.over = d > 0.5 ? was.over + 1 : 0;
          const step = now.over >= 2 ? Math.floor(d) + 1 : 0; // 1: over 500 m, 2: over 1 km, 3: over 2 km...
          if (step > was.step) {
            tell(me ? t('You are {d} from the group.', { d: far(d) }) : pts.length === 2 ? t('{name} is {d} from you.', { name: r.name, d: far(d) }) : t('{name} is {d} from the group.', { name: r.name, d: far(d) }));
            now.step = step;
          } else if (was.step > 0 && d < 0.3) {
            tell(me ? t('You are with the group again.') : pts.length === 2 ? t('{name} is with you again.', { name: r.name }) : t('{name} is with the group again.', { name: r.name }));
            now.step = 0;
          }
        }
      }
      apart.current.set(r.id, now);
    }
    for (const id of apart.current.keys()) if (!keep.has(id)) apart.current.delete(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, line]);

  // The ride ended or I was taken out of it, not by my own tap: said once, so the chip does not just vanish.
  const lastRide = useRef<State['ride']>(null);
  useEffect(() => {
    const was = lastRide.current;
    lastRide.current = state.ride;
    if (!was || state.ride) return;
    if (!leftMyself.current) {
      const text = was.leader ? t('The group ride has ended.') : t('The group ride with {name} has ended for you.', { name: was.leaderName });
      flash(text);
      sayRef.current(text);
    }
    leftMyself.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.ride]);

  // A rider's crash alarm went out: said aloud and shown once per alarm, and again when they answer that they are fine.
  const told = useRef(new Set<string>());
  useEffect(() => {
    for (const r of state.ride?.members ?? []) {
      if (r.id === state.ride!.you) continue;
      if (r.fallen && !told.current.has(r.id)) {
        told.current.add(r.id);
        const d = mine ? far(km(mine, [r.fallen.lon, r.fallen.lat])) : '';
        const text = d ? t('{name} may have fallen, {d} from you. They have not answered their phone.', { name: r.name, d }) : t('{name} may have fallen. They have not answered their phone.', { name: r.name });
        flash(text);
        sayRef.current(text, true);
      } else if (!r.fallen && told.current.has(r.id)) {
        told.current.delete(r.id);
        const text = t('{name} says they are OK.', { name: r.name });
        flash(text);
        sayRef.current(text, true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const act = async (url: string, body: unknown, after?: () => void | Promise<void>, at = 'top') => {
    if (busy) return;
    where.current = at;
    setBusy(true);
    setNote('');
    try {
      const res = await post(url, body);
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setNote(d.error ?? t('That did not work. Try again in a minute.'));
      else await after?.();
    } catch {
      setNote(t('No connection. Try again when you have signal.'));
    }
    setBusy(false);
    void tick();
  };
  const join = (id: string, yes: boolean) =>
    act('/api/group', { action: 'answer', ride: id, yes }, async () => {
      if (!yes) return;
      const res = await fetch('/api/group?route=1');
      const d = res.ok ? await res.json() : null;
      if (d?.route) onRoute(d.route as R);
      flash(d?.route ? t('You are in the group ride. The leader’s route is on your map.') : t('You are in the group ride.'));
    }, 'ask');
  const start = () => act('/api/group', inRide ? { action: 'ask', friends: picked } : { action: 'start', friends: picked, route }, () => setPicked([]), 'start');
  const leave = () => {
    leftMyself.current = true;
    return act('/api/group', { action: 'leave' }, undefined, 'ride');
  };
  // The follow link: for family at home. Alone, it starts a ride of one.
  const [link, setLink] = useState('');
  const follow = async () => {
    where.current = 'follow';
    setNote('');
    try {
      if (!inRide) {
        const made = await post('/api/group', { action: 'start', friends: [], route, solo: true });
        if (!made.ok) return setNote((await made.json().catch(() => ({}))).error ?? t('That did not work. Try again in a minute.'));
      }
      const res = await post('/api/group', { action: 'follow', on: true });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) return setNote(d.error ?? t('That did not work. Try again in a minute.'));
      setLink(d.url);
      if (navigator.share) await navigator.share({ title: 'MotoNav', text: t('Follow my ride on the map'), url: d.url }).catch(() => {});
      else await navigator.clipboard.writeText(d.url).then(() => setNote(t('Link copied. Send it to those who may follow you.'), true)).catch(() => {});
    } catch {
      setNote(t('No connection. Try again when you have signal.'));
    }
    void tick();
  };
  const followStop = () => act('/api/group', { action: 'follow', on: false }, () => setLink(''), 'follow');
  const followUrl = link || (state.ride?.follow ? `${location.origin}/follow/${state.ride.follow}` : '');
  const showQr = async () => {
    where.current = 'friends';
    setNote('');
    try {
      const res = await post('/api/friends', { action: 'code' });
      if (res.ok) setQr({ ...(await res.json()), until: Date.now() + QR_MS });
      else setNote(t('That did not work. Try again in a minute.'));
    } catch {
      setNote(t('No connection. Try again when you have signal.'));
    }
  };
  const ask = state.asks[0];
  const riders = state.ride?.members.filter((m) => m.state === 'in') ?? [];
  const inIds = new Set(state.ride?.members.filter((m) => m.state === 'in' || m.state === 'asked').map((m) => m.id) ?? []);
  const free = friends.filter((f) => !inIds.has(f.id));

  return (
    <>
      {inRide && !open && (
        <button className={`group-chip${riding ? ' riding' : ''}`} onClick={onOpen} title={t('Your position is shared with this group')}>
          {riders.length > 1 ? t('Group ride: {n} riders', { n: riders.length }) : state.ride?.members.length === 1 ? t('Sharing your position') : t('Group ride: waiting for the others')}
        </button>
      )}
      {ask && !open && !riding && (
        <div className="dialog-back">
          <div className="dialog" role="dialog" aria-label={t('Group ride')}>
            <p>
              <b>{t('{name} started a group ride.', { name: ask.leaderName })}</b>
            </p>
            <p className="muted small">{t('If you join, everyone in the ride sees where you are on the map until you leave or the ride ends.')}</p>
            {noteHere('ask')}
            <div className="actions">
              <button className="primary" disabled={busy} onClick={() => join(ask.id, true)}>
                {t('Join')}
              </button>
              <button className="secondary" disabled={busy} onClick={() => join(ask.id, false)}>
                {t('Not now')}
              </button>
            </div>
          </div>
        </div>
      )}
      {open && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label={t('Friends and group ride')} ref={sheetRef}>
          <header>
            <h2>{t('Friends and group ride')}</h2>
            <button className="link" onClick={onClose}>
              {t('Close')}
            </button>
          </header>
          <div className="overlay-body group">
            {noteHere('top')}
            {state.ride && (
              <section>
                <h3>{t('Group ride')}</h3>
                <ul className="saved-list">
                  {state.ride.members
                    .filter((m) => m.state === 'in' || m.state === 'asked')
                    .map((m) => (
                      <li key={m.id}>
                        <div className="row">
                          <b>
                            {m.name}
                            {m.leader ? ` (${t('leader')})` : ''}
                            {m.id === state.ride!.you ? ` (${t('you')})` : ''}
                          </b>
                          <span>
                            {m.fallen
                              ? t('may have fallen')
                              : m.state === 'asked'
                              ? t('asked, has not answered')
                              : m.id === state.ride!.you
                                ? t('sharing your position')
                                : !m.pos
                                  ? t('no position yet')
                                  : [mine ? t('{d} from you', { d: far(km(mine, [m.pos.lon, m.pos.lat])) }) : '', age(m.pos.ago)].filter(Boolean).join(', ') || t('on the map')}
                          </span>
                        </div>
                        {state.ride!.leader && m.id !== state.ride!.you && (
                          <button className="del" disabled={busy} aria-label={t('Remove {name}', { name: m.name })} onClick={twice(`out:${m.id}`, () => void act('/api/group', { action: 'remove', id: m.id }, undefined, 'ride'))}>
                            {sure === `out:${m.id}` ? t('Tap again to remove') : t('Remove')}
                          </button>
                        )}
                      </li>
                    ))}
                </ul>
                <p className="muted small">{t('Everyone in the ride sees the others on the map. Positions are not stored: only the latest one is held, and it is forgotten when the ride ends.')}</p>
                {noteHere('ride')}
                <button className="secondary" disabled={busy} onClick={state.ride.leader && state.ride.members.length > 1 ? twice('end', leave) : leave}>
                  {state.ride.members.length === 1 ? t('Stop sharing') : state.ride.leader ? (sure === 'end' ? t('Tap again to end the ride') : t('End the ride for everyone')) : t('Leave the ride')}
                </button>
              </section>
            )}
            <section>
              <h3>{t('Follow link for family')}</h3>
              {noteHere('follow')}
              {followUrl ? (
                <>
                  <p className="link-url">{followUrl}</p>
                  <p className="muted small">{t('Anyone with this link sees you on a map, without an account, until you switch it off or the ride ends. They see only you, not the others.')}</p>
                  <div className="actions">
                    <button className="secondary" onClick={follow}>
                      {t('Send the link again')}
                    </button>
                    <button className="secondary" disabled={busy} onClick={followStop}>
                      {t('Switch the link off')}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="muted small">{inRide ? t('Let family follow you on a map during this ride, without an account.') : t('Let family follow you on a map, without an account. This starts sharing your position until you end it.')}</p>
                  <button className="secondary" onClick={follow}>
                    {t('Make a follow link')}
                  </button>
                </>
              )}
            </section>
            {(!state.ride || state.ride.leader) && (
              <section>
                <h3>{state.ride ? t('Ask more friends') : t('Start a group ride')}</h3>
                {free.length === 0 ? (
                  <p className="muted">{friends.length ? t('All your friends are in the ride.') : t('Add a friend first: show your QR code below.')}</p>
                ) : (
                  <>
                    {free.map((f) => (
                      <label key={f.id} className="toggle">
                        <input type="checkbox" checked={picked.includes(f.id)} onChange={(e) => setPicked((all) => (e.target.checked ? [...all, f.id] : all.filter((x) => x !== f.id)))} />
                        {f.name}
                      </label>
                    ))}
                    {!state.ride && <p className="muted small">{route ? t('The route on your map is shared with those who join.') : t('Plan a route first if you want to share it with the group.')}</p>}
                    {noteHere('start')}
                    <button className="primary" disabled={busy || !picked.length} onClick={start}>
                      {state.ride ? t('Ask them') : t('Start and ask them')}
                    </button>
                  </>
                )}
              </section>
            )}
            <section>
              <h3>{`${t('Friends')} (${friends.length})`}</h3>
              {asks.map((a) => (
                <div key={a.id} className="group-ask">
                  <span>{t('{name} wants to be your friend.', { name: a.name })}</span>
                  <button className="link" disabled={busy} onClick={() => act('/api/friends', { action: 'answer', id: a.id, yes: true }, loadFriends, 'friends')}>
                    {t('Accept')}
                  </button>
                  <button className="link" disabled={busy} onClick={() => act('/api/friends', { action: 'answer', id: a.id, yes: false }, loadFriends, 'friends')}>
                    {t('No')}
                  </button>
                </div>
              ))}
              <ul className="saved-list">
                {friends.map((f) => (
                  <li key={f.id}>
                    <div className="row">
                      <b>{f.name}</b>
                    </div>
                    <button
                      className="del"
                      aria-label={t('Remove {name}', { name: f.name })}
                      onClick={twice(`friend:${f.id}`, async () => {
                        where.current = 'friends';
                        setNote('');
                        try {
                          const res = await fetch(`/api/friends?id=${f.id}`, { method: 'DELETE' });
                          if (!res.ok) setNote((await res.json().catch(() => ({}))).error ?? t('That did not work. Try again in a minute.'));
                          else setNote(t('{name} is no longer your friend.', { name: f.name }), true);
                        } catch {
                          setNote(t('No connection. Try again when you have signal.'));
                        }
                        void loadFriends();
                        void tick();
                      })}
                    >
                      {sure === `friend:${f.id}` ? t('Tap again to remove') : t('Remove')}
                    </button>
                  </li>
                ))}
              </ul>
              {noteHere('friends')}
              {qr && qrLeft === 0 ? (
                <div className="group-qr">
                  <p className="muted small">{t('The code has run out.')}</p>
                  <button className="secondary" disabled={busy} onClick={showQr}>
                    {t('Show a new one')}
                  </button>
                </div>
              ) : qr ? (
                <div className="group-qr">
                  <img src={qr.qr} alt={t('Your friend code')} width={240} height={240} />
                  <p className="muted small">{t('Your friend scans this with the phone’s camera and signs in.')}</p>
                  <p className="muted small">{t('Good for {time} more.', { time: `${Math.floor(qrLeft / 60)}:${String(qrLeft % 60).padStart(2, '0')}` })}</p>
                  <button className="link" onClick={() => setQr(null)}>
                    {t('Hide the code')}
                  </button>
                </div>
              ) : (
                <button className="secondary" disabled={busy} onClick={showQr}>
                  {t('Show my QR code')}
                </button>
              )}
              <form
                className="group-mail"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(
                    '/api/friends',
                    { action: 'email', email },
                    () => {
                      setEmail('');
                      setNote(t('If that address has a MotoNav account, the rider now sees your request.'), true);
                    },
                    'mail',
                  );
                }}
              >
                <label>
                  {t('Or ask by email')}
                  <input type="email" autoComplete="off" required value={email} onChange={(e) => setEmail(e.target.value)} />
                </label>
                <button className="secondary" type="submit" disabled={busy}>
                  {t('Ask')}
                </button>
              </form>
              {noteHere('mail')}
            </section>
          </div>
        </div>
      )}
    </>
  );
}
