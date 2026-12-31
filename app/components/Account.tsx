'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { getLang, LANGS, setLang, subscribeLang, t, type Lang } from '@/lib/i18n';
import { downloadMyData } from '@/lib/myData';
import { clearLocal } from './clearLocal';

// The rider's own tab on the account page: who is signed in, the settings
// this browser keeps, and everything saved on the server, with delete. Every
// call here answers for the signed-in rider only (the API keys on the session).
type Me = { email: string; name: string; signedIn: boolean; admin: boolean };
type RouteRow = { id: string; name: string; savedAt: string; km: number; hours: number };
type PlaceRow = { id: string; name: string; detail: string };
type RideRow = { id: string; name?: string; startedAt?: string; km?: number };
type GarageBike = { name: string; used: boolean; rangeKm: number | null; fastRangeKm: number | null; reservePct: number | null; gravel: boolean };
type Prefs = { bikes: GarageBike[]; mapKind: string; show: string[]; brands: string[]; rough: boolean };

const GROUP_LABEL: Record<string, string> = { fuel: 'Fuel stations', fire: 'Fireplaces', sights: 'Sights', cafe: 'Eat', maker: 'Wine, beer, cider', camera: 'Cameras' };
const MAP_KIND_LABEL: Record<string, string> = { map: 'map', sat: 'aerial photos' };

function kept<T>(key: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
function readPrefs(): Prefs {
  const list = kept<{ id?: string; name?: string; rangeKm?: unknown; fastRangeKm?: unknown; reservePct?: unknown; gravel?: unknown }[]>('motonav.bikes', []);
  const bikes = Array.isArray(list) ? list.filter((b) => typeof b?.name === 'string') : [];
  const id = kept('motonav.bikeId', { id: '' }).id;
  const show = kept<string[]>('motonav.show', ['fuel', 'fire', 'sights', 'camera']);
  const brands = kept<string[]>('motonav.fuelBrands', []);
  return {
    bikes: bikes.map((b, n) => ({
      name: b.name as string,
      used: id ? b.id === id : n === 0,
      rangeKm: num(b.rangeKm),
      fastRangeKm: num(b.fastRangeKm),
      reservePct: num(b.reservePct),
      gravel: b.gravel === true,
    })),
    mapKind: kept('motonav.mapKind', { kind: 'map' }).kind,
    show: Array.isArray(show) ? show.filter((k) => k in GROUP_LABEL) : [],
    brands: Array.isArray(brands) ? brands.filter((b) => typeof b === 'string') : [],
    rough: kept('motonav.rough', { on: false }).on === true,
  };
}

export default function Account({ me, hidden }: { me: Me; hidden: boolean }) {
  const lang = useSyncExternalStore(subscribeLang, getLang, () => 'en' as Lang);
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [routes, setRoutes] = useState<RouteRow[] | null>(null);
  const [places, setPlaces] = useState<PlaceRow[]>([]);
  const [rides, setRides] = useState<RideRow[]>([]);
  const [removing, setRemoving] = useState('');
  const [leaving, setLeaving] = useState<'' | 'ask' | 'busy'>('');
  const leave = async () => {
    setLeaving('busy');
    try {
      const res = await fetch('/api/me', { method: 'DELETE' });
      if (res.ok) {
        await clearLocal();
        // the front page confirms the removal (it reads ?removed=1)
        location.href = '/?removed=1';
        return;
      }
      setLeaveError((await res.json().catch(() => ({}))).error ?? t('Could not remove the account. Try again in a minute.'));
    } catch {
      setLeaveError(t('Could not remove the account. Try again in a minute.'));
    }
    setLeaving('');
  };
  const [error, setError] = useState('');
  const [leaveError, setLeaveError] = useState(''); // shown beside the removal buttons, not at the top of the page
  // Crash detection (on trial, admins): the person who is told
  const [contact, setContact] = useState<{ email: string; saved: string; note: string } | null>(null);
  useEffect(() => {
    if (!me.signedIn || !me.admin) return;
    fetch('/api/crash')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setContact({ email: d.contact ?? '', saved: d.contact ?? '', note: '' }))
      .catch(() => {});
  }, [me.signedIn, me.admin]);
  const saveContact = async () => {
    if (!contact) return;
    try {
      const res = await fetch('/api/crash', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'contact', email: contact.email }) });
      const d = await res.json().catch(() => ({}));
      const email = contact.email.trim().toLowerCase();
      setContact(res.ok ? { email, saved: email, note: email ? t('Saved. They get one mail saying you named them.') : t('Removed.') } : { ...contact, note: d.error ? t(d.error) : t('That did not work. Try again in a minute.') });
    } catch {
      setContact({ ...contact, note: t('No connection. Try again when you have signal.') });
    }
  };

  useEffect(() => {
    setPrefs(readPrefs());
    document.documentElement.lang = getLang();
    (async () => {
      try {
        const [fav, rec] = await Promise.all([fetch('/api/favorites'), fetch('/api/rides')]);
        if (!fav.ok || !rec.ok) throw new Error();
        const f = await fav.json();
        setRoutes(f.routes ?? []);
        setPlaces(f.places ?? []);
        setRides((await rec.json()).rides ?? []);
      } catch {
        setError(t('Could not load what you saved. Try again in a minute.'));
      }
    })();
  }, []);

  const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(lang === 'en' ? undefined : lang, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const drop = async (kind: 'route' | 'place' | 'ride', id: string) => {
    setRemoving('');
    try {
      const res = await fetch(kind === 'ride' ? `/api/rides?id=${id}` : `/api/favorites?type=${kind}&id=${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error();
      if (kind === 'route') setRoutes((all) => (all ?? []).filter((x) => x.id !== id));
      else if (kind === 'place') setPlaces((all) => all.filter((x) => x.id !== id));
      else setRides((all) => all.filter((x) => x.id !== id));
      setError('');
    } catch {
      setError(t('Could not delete it. Try again in a minute.'));
    }
  };
  const download = async () => {
    const out = await downloadMyData();
    if (out === 'signin') location.href = `/api/auth/login?next=${location.pathname}`;
    else setError(out === 'ok' ? '' : out.error);
  };
  const signOut = async () => {
    try {
      const res = await fetch('/api/auth/logout', { method: 'POST' });
      const to = (await res.json()).url ?? '/';
      await clearLocal();
      location.href = to;
    } catch {
      setError(t('Could not sign out: no connection'));
    }
  };

  // One saved thing: its line, and Delete asked twice.
  const row = (kind: 'route' | 'place' | 'ride', id: string, name: string, detail: string) => (
    <li key={id}>
      <div className="row">
        <b>{name}</b>
        {detail && <span>{detail}</span>}
      </div>
      {removing === `${kind}:${id}` ? (
        <>
          <button className="del danger" onClick={() => drop(kind, id)}>
            {t('Delete for good')}
          </button>
          <button className="del" onClick={() => setRemoving('')}>
            {t('Keep')}
          </button>
        </>
      ) : (
        <button className="del" onClick={() => setRemoving(`${kind}:${id}`)} aria-label={t('Delete {name}', { name })}>
          {t('Delete')}
        </button>
      )}
    </li>
  );
  const none = <p className="muted">{t('Nothing here yet.')}</p>;

  return (
    <>
      <section hidden={hidden}>
        <h3>{t('Account')}</h3>
        {error && (
          <p className="note warn" role="alert">
            {error}
          </p>
        )}
        <dl className="prefs">
          {me.signedIn && (
            <div>
              <dt>{t('Signed in as')}</dt>
              <dd>{me.email || me.name}</dd>
            </div>
          )}
          {me.signedIn && me.name && me.email && (
            <div>
              <dt>{t('Name')}</dt>
              <dd>{me.name}</dd>
            </div>
          )}
        </dl>
        <p className="account">
          <button className="link" onClick={download}>
            {t('Download my data')}
          </button>
          <a className="link" href="/privacy">
            {t('Privacy')}
          </a>
          <a className="link" href="/terms">
            {t('Terms')}
          </a>
          {me.signedIn && (
            <button className="link" onClick={signOut}>
              {t('Sign out')}
            </button>
          )}
        </p>

        {contact && (
          <>
            <h3>{t('Crash detection')}</h3>
            <p className="muted small">
              {t('When the phone feels a hard impact during a ride and you do not answer within a minute, this person gets a mail with your position, and the riders in your group ride see it. Switch detection on in the menu. It is not an emergency call: MotoNav does not call the rescue service.')}
            </p>
            <label className="contact">
              <span>{t('Email of the person to tell')}</span>
              <input type="email" inputMode="email" autoComplete="off" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value, note: '' })} />
            </label>
            <p className="account">
              <button className="link" disabled={contact.email.trim().toLowerCase() === contact.saved} onClick={saveContact}>
                {t('Save')}
              </button>
              {contact.note && (
                <span className="muted small" role="status">
                  {contact.note}
                </span>
              )}
            </p>
          </>
        )}

        <h3>{t('Settings on this device')}</h3>
        {prefs && (
          <dl className="prefs">
            {me.admin && (
              <div>
                <dt>{t('Language')}</dt>
                <dd>
                  <select className="lang" aria-label={t('Language')} value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
                    {LANGS.map(([code, name]) => (
                      <option key={code} value={code}>
                        {name}
                      </option>
                    ))}
                  </select>
                </dd>
              </div>
            )}
            <div>
              <dt>{t('Map view')}</dt>
              <dd>{t(MAP_KIND_LABEL[prefs.mapKind] ?? 'map')}</dd>
            </div>
            <div>
              <dt>{t('Shown on the map')}</dt>
              <dd>{prefs.show.length ? prefs.show.map((k) => t(GROUP_LABEL[k])).join(', ') : t('Nothing')}</dd>
            </div>
            <div>
              <dt>{t('Fuel chains you prefer')}</dt>
              <dd>{prefs.brands.length ? prefs.brands.join(', ') : t('Any')}</dd>
            </div>
            <div>
              <dt>{t('Rough forest tracks')}</dt>
              <dd>{prefs.rough ? t('Allowed') : t('Left out')}</dd>
            </div>
          </dl>
        )}
        {prefs && (
          <>
            <h3>{`${t('Garage')} (${prefs.bikes.length})`}</h3>
            {prefs.bikes.length === 0 && none}
            <ul className="saved-list">
              {prefs.bikes.map((b, n) => (
                <li key={n}>
                  <div className="row">
                    <b>
                      {b.name}
                      {b.used ? ` (${t('in use')})` : ''}
                    </b>
                    <span>
                      {[
                        b.rangeKm != null ? t('{km} km on a tank', { km: Math.round(b.rangeKm) }) : '',
                        b.fastRangeKm != null ? t('{km} km at speed', { km: Math.round(b.fastRangeKm) }) : '',
                        b.reservePct != null ? t('reserve {pct} %', { pct: Math.round(b.reservePct) }) : '',
                        b.gravel ? t('gravel') : '',
                      ]
                        .filter(Boolean)
                        .join(', ')}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="muted small">{t('These are kept in this browser only and are changed on the map screen. Another phone has its own.')}</p>
      </section>

      <section hidden={hidden}>
        <h3>{routes ? `${t('Routes')} (${routes.length})` : t('Routes')}</h3>
        {!routes && !error && <p className="muted">{t('Loading…')}</p>}
        {routes?.length === 0 && none}
        <ul className="saved-list">{(routes ?? []).map((r) => row('route', r.id, r.name, `${Math.round(r.km)} km, ${day(r.savedAt)}`))}</ul>

        <h3>{`${t('Places')} (${places.length})`}</h3>
        {routes && places.length === 0 && none}
        <ul className="saved-list">{places.map((p) => row('place', p.id, p.name, p.detail))}</ul>
      </section>

      <section hidden={hidden}>
        <h3>{`${t('Recorded rides')} (${rides.length})`}</h3>
        {routes && rides.length === 0 && none}
        <ul className="saved-list">
          {rides.map((r) => row('ride', r.id, r.name || t('Recorded ride'), [typeof r.km === 'number' ? `${Math.round(r.km)} km` : '', day(r.startedAt)].filter(Boolean).join(', ')))}
        </ul>
        <p className="muted small">{t('Routes, places and recorded rides are kept on the MotoNav server under your account. Deleting one here removes it for good.')}</p>
      </section>

      {me.signedIn && !me.admin && (
        <section hidden={hidden}>
          <h3>{t('Remove my account')}</h3>
          <p className="muted small">{t('Your account is switched off at once and you are signed out. After 14 days it and everything saved under it are deleted for good; until then, write to info@motonav.app to get it back. Your bikes and settings stay in this browser until you clear it.')}</p>
          {leaveError && (
            <p className="note warn" role="alert">
              {leaveError}
            </p>
          )}
          {leaving ? (
            <div className="actions">
              <button className="secondary danger" disabled={leaving === 'busy'} onClick={leave}>
                {leaving === 'busy' ? t('Removing…') : t('Yes, remove my account')}
              </button>
              <button className="secondary" disabled={leaving === 'busy'} onClick={() => setLeaving('')}>
                {t('Keep my account')}
              </button>
            </div>
          ) : (
            <button className="secondary" onClick={() => setLeaving('ask')}>
              {t('Remove my account')}
            </button>
          )}
        </section>
      )}
    </>
  );
}
