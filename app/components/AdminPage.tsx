'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import Account from '@/components/Account';
import { getLang, subscribeLang, t, type Lang } from '@/lib/i18n';

// The account page. Every rider gets the "My data" tab: their own settings
// and what they saved. Admins get the other tabs as well: riders, visitors,
// maps. The admin APIs check the role themselves; hiding the tabs is not the lock.
type Who = { email: string; name: string; signedIn: boolean; admin: boolean };
type Rider = { id: string; email: string; name: string; admin: boolean; early: boolean; invited: string; lastSeen: string | null; waiting: boolean; removed: string | null };
const KEEP_DAYS = 14; // as in lib/keycloakAdmin.ts
type Handover = { email: string; password: string };
type InviteLink = { code: string; label: string; maxUses: number; used: number; expires: string; revoked: boolean; open: boolean; url: string };
type Tab = 'you' | 'bikers' | 'analytics' | 'platform';
const TABS: [Tab, string][] = [
  ['you', 'My data'],
  ['bikers', 'Bikers'],
  ['analytics', 'Analytics'],
  ['platform', 'Platform'],
];
type Level = 'public' | 'early' | 'admin';
type MapLevel = { country: string; level: Level; view: [number, number, number] };
const LEVEL_LABEL: Record<Level, string> = { public: 'Everyone', early: 'Early access', admin: 'Admins only' };
const RIDER_LEVEL: Record<Level, string> = { public: 'Rider', early: 'Early access', admin: 'Admin' };
const countryName = (c: string) => c[0].toUpperCase() + c.slice(1).replace('-', ' ');
type Count = { name: string; n: number };
type Visits = { days: number; visitors: number; visits: number; views: number; avgSeconds: number; perDay: { day: string; visitors: number; views: number }[]; pages: Count[]; sources: Count[]; devices: Count[]; browsers: Count[]; systems: Count[]; languages: Count[]; events: Count[]; missing: Count[] };
const EVENT_LABEL: Record<string, string> = { joined: 'Accounts made by invite link', ride: 'Rides started', 'test-ride': 'Test rides started' };
const PAGE_LABEL: Record<string, string> = { '/': 'Front page', '/app': 'The app', '/app/admin': 'Admin', '/app/account': 'Account', '/join': 'Invite link page' };
type Item = { id: string; at: string; kind: 'bug' | 'feature'; text: string; from: string; page: string; status: string };
const NEXT: Record<string, [string, string][]> = { new: [['doing', 'Doing'], ['done', 'Done'], ['closed', 'Close']], doing: [['done', 'Done'], ['new', 'Not yet'], ['closed', 'Close']] };

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export default function Admin() {
  const [riders, setRiders] = useState<Rider[] | null>(null);
  const [me, setMe] = useState('');
  const [who, setWho] = useState<Who | null>(null);
  useSyncExternalStore(subscribeLang, getLang, () => 'en' as Lang); // redraw when the language changes
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [handover, setHandover] = useState<Handover | null>(null);
  const [copied, setCopied] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  // Taking back a link and removing a waiting-list entry take a second tap within five seconds;
  // raising a rider to Admin is asked once more with Yes / No.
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
  const [raising, setRaising] = useState<Rider | null>(null);
  const [mailed, setMailed] = useState('');
  const [items, setItems] = useState<Item[] | null>(null);
  const [links, setLinks] = useState<InviteLink[]>([]);
  const [waiting, setWaiting] = useState<{ email: string; name: string; link: string; at: string }[]>([]);
  const [visits, setVisits] = useState<Visits | null>(null);
  const [period, setPeriod] = useState(30);
  // The page's tabs; the last one used is opened again. A rider has only the first.
  const [kept, setTab] = useState<Tab>('you');
  const tab: Tab = who?.admin ? kept : 'you';
  useEffect(() => {
    try {
      const kept = localStorage.getItem('motonav.adminTab') as Tab | null;
      if (kept && TABS.some(([t]) => t === kept)) setTab(kept);
    } catch {
      /* private window: starts on the first tab */
    }
  }, []);
  const openTab = (t: Tab) => {
    setTab(t);
    try {
      localStorage.setItem('motonav.adminTab', t);
    } catch {
      /* works for this visit only */
    }
  };
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUses, setLinkUses] = useState('30');
  const [linkDays, setLinkDays] = useState('30');
  const [copiedLink, setCopiedLink] = useState('');
  const [maps, setMaps] = useState<MapLevel[]>([]);
  const [reach, setReach] = useState<Record<Level, number> | null>(null);
  const [signedOut, setSignedOut] = useState(false);

  const call = async (url: string, init?: RequestInit) => {
    try {
      const res = await fetch(url, init);
      if (res.status === 401) {
        // the session ran out: said in place, not a jump away that loses what was typed
        setSignedOut(true);
        setError('Your session has ended. Sign in again, then try once more.');
        return null;
      }
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'That did not work');
        return null;
      }
      setError('');
      return data;
    } catch {
      setError('No connection to the server');
      return null;
    }
  };
  const start = async () => {
    const mine: Who | null = await call('/api/me');
    if (!mine) return;
    setWho(mine);
    if (mine.admin) void load();
  };
  const load = async () => {
    const data = await call('/api/admin/riders');
    if (data) {
      setRiders(data.riders);
      setMe(data.me);
      const fb = await call('/api/admin/feedback');
      if (fb) setItems(fb.items);
      const ln = await call('/api/admin/links');
      if (ln) {
        setLinks(ln.links);
        setWaiting(ln.waiting ?? []);
      }
      const mp = await call('/api/admin/maps');
      if (mp) {
        setMaps(mp.maps);
        setReach(mp.reach);
      }
      void loadVisits(30);
    }
  };
  const loadVisits = async (days: number) => {
    setPeriod(days);
    const v = await call(`/api/admin/visitors?days=${days}`);
    if (v) setVisits(v);
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLink(text);
    } catch {
      setError('Could not copy: select the link and copy it by hand');
    }
  };
  const makeLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const out = await call('/api/admin/links', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: linkLabel, maxUses: Number(linkUses), days: Number(linkDays) }),
    });
    if (!out) return;
    setLinkLabel('');
    setLinks((l) => [out.link, ...l]);
    void copy(out.link.url);
  };
  const setRiderLevel = async (r: Rider, level: Level) => {
    if (await call('/api/admin/riders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: r.id, action: 'level', level }) })) {
      setRiders((all) => (all ?? []).map((x) => (x.id === r.id ? { ...x, admin: level === 'admin', early: level === 'early' } : x)));
      const mp = await call('/api/admin/maps');
      if (mp) setReach(mp.reach);
    }
  };
  const setMapLevel = async (country: string, level: Level) => {
    if (await call('/api/admin/maps', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ country, level }) }))
      setMaps((all) => all.map((m) => (m.country === country ? { ...m, level } : m)));
  };
  const revoke = async (l: InviteLink) => {
    if (await call(`/api/admin/links?code=${l.code}`, { method: 'DELETE' })) setLinks((all) => all.map((x) => (x.code === l.code ? { ...x, revoked: true, open: false } : x)));
  };
  const mark = async (id: string, status: string) => {
    if (await call('/api/admin/feedback', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, status }) })) {
      const fb = await call('/api/admin/feedback');
      if (fb) setItems(fb.items);
    }
  };
  useEffect(() => {
    void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const post = (body: unknown) => call('/api/admin/riders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const address = email.trim().toLowerCase();
    const out = await post({ email: address, name });
    setBusy(false);
    if (!out) return;
    setMailed(out.mailed ? address : '');
    setHandover(out.mailed ? null : { email: address, password: out.password });
    setCopied(false);
    setEmail('');
    setName('');
    void load();
  };
  // From the waiting list: the same invitation as the form above makes.
  const inviteWaiting = async (w: { email: string; name: string }) => {
    if (busy) return;
    setBusy(true);
    const out = await post({ email: w.email, name: w.name });
    setBusy(false);
    if (!out) return;
    setMailed(out.mailed ? w.email : '');
    setHandover(out.mailed ? null : { email: w.email, password: out.password });
    setCopied(false);
    void load();
  };
  const dropWaiting = async (address: string) => {
    if (await call(`/api/admin/links?wait=${encodeURIComponent(address)}`, { method: 'DELETE' })) setWaiting((all) => all.filter((w) => w.email !== address));
  };
  const again = async (r: Rider) => {
    const out = await post({ id: r.id, action: 'password' });
    if (out) {
      setHandover({ email: r.email, password: out.password });
      setCopied(false);
      void load();
    }
  };
  const remove = async (r: Rider) => {
    setRemoving(null);
    if (await call(`/api/admin/riders?id=${r.id}${r.removed ? '&now=1' : ''}`, { method: 'DELETE' })) void load();
  };
  const restore = async (r: Rider) => {
    if (await call('/api/admin/riders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: r.id, action: 'restore' }) })) void load();
  };
  const message = handover ? `MotoNav invite\nGo to https://motonav.app and press Sign in.\nEmail: ${handover.email}\nOne-time password: ${handover.password}\nYou will be asked to choose your own password.` : '';

  return (
    <div className="overlay admin">
      <header>
        <h2>{who?.admin ? 'Admin' : t('Account')}</h2>
        <a className="link" href="/app">
          {t('Back to the map')}
        </a>
      </header>
      <div className="overlay-body" data-tab={tab}>
        {error && (
          <p className="note warn" role="alert">
            {error}{' '}
            {signedOut && <a href={`/api/auth/login?next=${encodeURIComponent('/app/admin')}`}>Sign in</a>}
          </p>
        )}

        {who?.admin && (
          <div className="seg admin-tabs" role="tablist" aria-label="Sections">
            {TABS.map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => openTab(id)}>
                {id === 'you' ? t(label) : label}
              </button>
            ))}
          </div>
        )}
        {!who && !error && <p className="muted">{t('Loading…')}</p>}
        {who && <Account me={who} hidden={tab !== 'you'} />}
        {who?.admin && !riders && !error && tab !== 'you' && <p className="muted">Loading…</p>}
        {who?.admin && riders && (
          <>
        <section hidden={tab !== 'bikers'}>
        <h3>Invite a rider</h3>
        <form className="invite" onSubmit={invite}>
          <label>
            Email
            <input type="email" name="email" autoComplete="off" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            Name
            <input type="text" name="name" autoComplete="off" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <button className="primary" type="submit" disabled={busy}>
            {busy ? 'Inviting…' : 'Invite'}
          </button>
        </form>

        {mailed && <p className="note">Invitation sent to {mailed} by email. Its link is good for 7 days.</p>}
        {handover && (
          <div className="handover">
            <p>
              <b>Pass this on to {handover.email}.</b> The password is shown only now.
            </p>
            <pre>{message}</pre>
            <div className="actions">
              <button
                className="secondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(message);
                    setCopied(true);
                  } catch {
                    setError('Could not copy: select the text and copy it by hand');
                  }
                }}
              >
                {copied ? 'Copied' : 'Copy the message'}
              </button>
              <button className="secondary" onClick={() => setHandover(null)}>
                Done
              </button>
            </div>
          </div>
        )}

        </section>
        <section hidden={tab !== 'bikers'}>
        <h3>Invite link for many riders</h3>
        <form className="invite link-form" onSubmit={makeLink}>
          <label className="wide">
            For whom (your own note)
            <input type="text" maxLength={60} placeholder="Club ride, forum post…" value={linkLabel} onChange={(e) => setLinkLabel(e.target.value)} />
          </label>
          <label>
            Riders
            <input type="number" inputMode="numeric" min={1} max={500} required value={linkUses} onChange={(e) => setLinkUses(e.target.value)} />
          </label>
          <label>
            Valid, days
            <input type="number" inputMode="numeric" min={1} max={365} required value={linkDays} onChange={(e) => setLinkDays(e.target.value)} />
          </label>
          <button className="secondary wide" type="submit">
            Make a link
          </button>
        </form>
        {links.length > 0 && (
          <ul className="saved-list feedback-list">
            {links.map((l) => (
              <li key={l.code}>
                <div className="row">
                  <b>
                    {l.label || 'Invite link'}: {l.used} of {l.maxUses} used
                  </b>
                  <span>{l.revoked ? 'Taken back' : l.open ? `Open until ${day(l.expires)}` : l.used >= l.maxUses ? 'Used up' : `Ran out ${day(l.expires)}`}</span>
                  {l.open && <p className="link-url">{l.url}</p>}
                  <div className="marks">
                    {l.open && (
                      <button className="link" onClick={() => copy(l.url)}>
                        {copiedLink === l.url ? 'Copied' : 'Copy the link'}
                      </button>
                    )}
                    {l.open && (
                      <button className="link" onClick={twice(`revoke:${l.code}`, () => void revoke(l))}>
                        {sure === `revoke:${l.code}` ? 'Tap again to take back' : 'Take back'}
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {waiting.length > 0 && (
          <>
            <h3>{`Waiting list (${waiting.length})`}</h3>
            <ul className="saved-list">
              {waiting.map((w) => (
                <li key={w.email}>
                  <div className="row">
                    <b>{w.email}</b>
                    <span>
                      {w.name ? `${w.name}, ` : ''}asked {day(w.at)}
                      {w.link ? `, came by "${w.link}"` : ''}
                    </span>
                  </div>
                  <button className="del start" disabled={busy} onClick={() => inviteWaiting(w)}>
                    Invite
                  </button>
                  <button className="del" onClick={twice(`wait:${w.email}`, () => void dropWaiting(w.email))} aria-label={`Take ${w.email} off the waiting list`}>
                    {sure === `wait:${w.email}` ? 'Tap again to remove' : 'Remove'}
                  </button>
                </li>
              ))}
            </ul>
            <p className="muted small">These people opened an invite link that had run out and left their address. Invite makes the account, as the form at the top does.</p>
          </>
        )}
        <p className="muted small">
          Anyone who has the link can make an account until it is used up. Riders who joined stay when a link is taken back. Everyone who joins starts as
          a plain rider; raise one to early access or admin in the list of riders.
        </p>

        </section>
        <section hidden={tab !== 'platform'}>
        <h3>Maps: who may use each country</h3>
        {maps.length > 0 && (
          <ul className="saved-list map-levels">
            {maps.map((m) => (
              <li key={m.country}>
                <label>
                  <span>{countryName(m.country)}</span>
                  <select value={m.level} onChange={(e) => void setMapLevel(m.country, e.target.value as Level)}>
                    {(['public', 'early', 'admin'] as Level[]).map((l) => (
                      <option key={l} value={l}>
                        {LEVEL_LABEL[l]}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="marks">
                  <span className="muted small">{reach ? `${reach[m.level]} ${reach[m.level] === 1 ? 'rider' : 'riders'} can use it` : ''}</span>
                  <a className="link" href={`/app?at=${m.view.join(',')}`}>
                    Show on map
                  </a>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="muted small">
          Everyone: all riders. Early access: admins and riders you have set to early access in the list of riders. Admins only: admins. A change takes effect within
          half a minute. A country added to the server later starts as Admins only.
        </p>

        </section>
        <section hidden={tab !== 'bikers'}>
        <h3>{riders ? `${riders.length} ${riders.length === 1 ? 'rider' : 'riders'}` : 'Riders'}</h3>
        <ul className="saved-list">
          {(riders ?? []).map((r) => (
            <li key={r.id}>
              <div className="row">
                <b>
                  {r.email}
                  {r.admin ? ' (admin)' : ''}
                </b>
                <span>
                  {r.name ? `${r.name}, ` : ''}
                  {r.removed
                    ? `removed ${day(r.removed)}, deleted for good on ${day(new Date(new Date(r.removed).getTime() + KEEP_DAYS * 86400_000).toISOString())}`
                    : r.waiting
                      ? `invited ${day(r.invited)}, has not signed in yet`
                      : r.lastSeen
                        ? `last signed in ${day(r.lastSeen)}`
                        : `invited ${day(r.invited)}`}
                </span>
              </div>
              {r.id !== me && !r.removed && (
                <select className="rider-level" aria-label={`Level of ${r.email}`} value={r.admin ? 'admin' : r.early ? 'early' : 'public'} onChange={(e) => (e.target.value === 'admin' ? setRaising(r) : void setRiderLevel(r, e.target.value as Level))}>
                  {(['public', 'early', 'admin'] as Level[]).map((l) => (
                    <option key={l} value={l}>
                      {RIDER_LEVEL[l]}
                    </option>
                  ))}
                </select>
              )}
              {raising?.id === r.id && (
                <div className="marks">
                  <span>Make {r.email} an admin? Admins see every rider and can change this page.</span>
                  <button
                    className="del danger"
                    onClick={() => {
                      setRaising(null);
                      void setRiderLevel(r, 'admin');
                    }}
                  >
                    Yes, make admin
                  </button>
                  <button className="del" onClick={() => setRaising(null)}>
                    No
                  </button>
                </div>
              )}
              {removing === r.id ? (
                <>
                  <button className="del danger" onClick={() => remove(r)}>
                    {r.removed ? 'Delete for good now' : 'Remove'}
                  </button>
                  <button className="del" onClick={() => setRemoving(null)}>
                    Keep
                  </button>
                </>
              ) : (
                <>
                  {r.removed ? (
                    <button className="del start" onClick={() => restore(r)} title="Switch the account back on, with everything the rider saved">
                      Bring back
                    </button>
                  ) : (
                    <button className="del start" onClick={() => again(r)} title="Give this rider a new one-time password">
                      New password
                    </button>
                  )}
                  {r.id !== me && (
                    <button className="del" onClick={() => setRemoving(r.id)} aria-label={`${r.removed ? 'Delete for good' : 'Remove'} ${r.email}`}>
                      {r.removed ? 'Delete now' : 'Remove'}
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
        <p className="muted small">Every new rider starts as Rider: the maps open to everyone. Early access adds the maps set to early access; Admin adds every map and this page. A change counts from the rider's next click. A removed rider is switched off at once and can be brought back for 14 days; after that the account and everything they saved are deleted for good.</p>

        </section>
        <section hidden={tab !== 'analytics'}>
        <h3>Visitors</h3>
        <div className="seg">
          {[7, 30, 90].map((d) => (
            <button key={d} className={period === d ? 'on' : ''} onClick={() => loadVisits(d)}>
              {d} days
            </button>
          ))}
        </div>
        {visits && (
          <div className="visits">
            <dl className="visit-totals">
              <div>
                <dt>Visitors</dt>
                <dd>{visits.visitors}</dd>
              </div>
              <div>
                <dt>Visits</dt>
                <dd>{visits.visits}</dd>
              </div>
              <div>
                <dt>Page views</dt>
                <dd>{visits.views}</dd>
              </div>
              <div>
                <dt>Time on a page</dt>
                <dd>{visits.avgSeconds >= 60 ? `${Math.floor(visits.avgSeconds / 60)} min ${visits.avgSeconds % 60} s` : `${visits.avgSeconds} s`}</dd>
              </div>
            </dl>
            <figure className="visit-chart">
              <div className="bars" role="img" aria-label={`Visitors per day over ${visits.days} days; the busiest day had ${Math.max(0, ...visits.perDay.map((d) => d.visitors))}`}>
                {visits.perDay.map((d) => (
                  <i key={d.day} title={`${d.day}: ${d.visitors} visitors, ${d.views} page views`} style={{ height: `${Math.max(2, (d.visitors / Math.max(1, ...visits.perDay.map((x) => x.visitors))) * 100)}%` }} />
                ))}
              </div>
              <figcaption>
                Visitors per day, {visits.perDay[0]?.day} to {visits.perDay[visits.perDay.length - 1]?.day}. Busiest day: {Math.max(0, ...visits.perDay.map((d) => d.visitors))}.
              </figcaption>
            </figure>
            {(
              [
                ['Pages', visits.pages.map((c) => ({ ...c, name: PAGE_LABEL[c.name] ?? c.name })), 'views'],
                ['Where visits came from', visits.sources, 'visits'],
                ['Things done', visits.events.map((c) => ({ ...c, name: EVENT_LABEL[c.name] ?? c.name })), 'times'],
                ['Pages not found', visits.missing ?? [], 'times'],
                ['Devices', visits.devices, 'visits'],
                ['Browsers', visits.browsers, 'visits'],
                ['Systems', visits.systems, 'visits'],
                ['Languages', visits.languages, 'visits'],
              ] as [string, Count[], string][]
            )
              .filter(([, rows]) => rows.length)
              .map(([title, rows, unit]) => (
                <table key={title} className="visit-table">
                  <thead>
                    <tr>
                      <th>{title}</th>
                      <th>{unit}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.name}>
                        <td>{r.name}</td>
                        <td>{r.n}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}
            <p className="muted small">
              Counted by MotoNav itself: no cookies, nothing kept in the visitor&rsquo;s browser, no IP address stored. A visitor is counted per day, so the same person on two days
              is two visitors. Rows are kept 14 months.
            </p>
          </div>
        )}

        </section>
        <section hidden={tab !== 'bikers'}>
        <h3>{items ? `Bugs and wishes (${items.length} open)` : 'Bugs and wishes'}</h3>
        {items?.length === 0 && <p className="muted">Nothing open.</p>}
        <ul className="saved-list feedback-list">
          {(items ?? []).map((x) => (
            <li key={x.id}>
              <div className="row">
                <b>
                  {x.kind === 'bug' ? 'Bug' : 'Wish'}
                  {x.status === 'doing' ? ' (doing)' : ''}
                </b>
                <p>{x.text}</p>
                <span>
                  {x.from}, {day(x.at)}
                  {x.page ? `, while ${x.page}` : ''}
                </span>
                <div className="marks">
                  {(NEXT[x.status] ?? []).map(([to, label]) => (
                    <button key={to} className="link" onClick={() => mark(x.id, to)}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </li>
          ))}
        </ul>
        </section>
          </>
        )}
      </div>
    </div>
  );
}
