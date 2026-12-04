'use client';

import { useEffect, useState } from 'react';

// Riders: who has an account, invite a new one, hand out a new one-time
// password, remove. Only for riders with the admin role (the API checks).
type Rider = { id: string; email: string; name: string; admin: boolean; invited: string; lastSeen: string | null; waiting: boolean };
type Handover = { email: string; password: string };
type InviteLink = { code: string; label: string; maxUses: number; used: number; expires: string; revoked: boolean; open: boolean; url: string };
type Count = { name: string; n: number };
type Visits = { days: number; visitors: number; visits: number; views: number; avgSeconds: number; perDay: { day: string; visitors: number; views: number }[]; pages: Count[]; sources: Count[]; devices: Count[]; browsers: Count[]; systems: Count[]; languages: Count[]; events: Count[]; missing: Count[] };
const EVENT_LABEL: Record<string, string> = { joined: 'Accounts made by invite link', ride: 'Rides started', 'test-ride': 'Test rides started' };
const PAGE_LABEL: Record<string, string> = { '/': 'Front page', '/app': 'The app', '/app/admin': 'Admin', '/join': 'Invite link page' };
type Item = { id: string; at: string; kind: 'bug' | 'feature'; text: string; from: string; page: string; status: string };
const NEXT: Record<string, [string, string][]> = { new: [['doing', 'Doing'], ['done', 'Done'], ['closed', 'Close']], doing: [['done', 'Done'], ['new', 'Not yet'], ['closed', 'Close']] };

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export default function Admin() {
  const [riders, setRiders] = useState<Rider[] | null>(null);
  const [me, setMe] = useState('');
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [handover, setHandover] = useState<Handover | null>(null);
  const [copied, setCopied] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [mailed, setMailed] = useState('');
  const [items, setItems] = useState<Item[] | null>(null);
  const [links, setLinks] = useState<InviteLink[]>([]);
  const [visits, setVisits] = useState<Visits | null>(null);
  const [period, setPeriod] = useState(30);
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUses, setLinkUses] = useState('30');
  const [linkDays, setLinkDays] = useState('30');
  const [copiedLink, setCopiedLink] = useState('');

  const call = async (url: string, init?: RequestInit) => {
    try {
      const res = await fetch(url, init);
      if (res.status === 401) {
        location.href = '/api/auth/login?next=/app/admin';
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
  const load = async () => {
    const data = await call('/api/admin/riders');
    if (data) {
      setRiders(data.riders);
      setMe(data.me);
      const fb = await call('/api/admin/feedback');
      if (fb) setItems(fb.items);
      const ln = await call('/api/admin/links');
      if (ln) setLinks(ln.links);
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
    void load();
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
    if (await call(`/api/admin/riders?id=${r.id}`, { method: 'DELETE' })) void load();
  };
  const message = handover ? `MotoNav invite\nGo to https://motonav.app and press Sign in.\nEmail: ${handover.email}\nOne-time password: ${handover.password}\nYou will be asked to choose your own password.` : '';

  return (
    <div className="overlay admin">
      <header>
        <h2>Admin</h2>
        <a className="link" href="/app">
          Back to the map
        </a>
      </header>
      <div className="overlay-body">
        {error && <p className="note warn">{error}</p>}

        {riders && (
          <>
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
                  {l.open && (
                    <div className="marks">
                      <button className="link" onClick={() => copy(l.url)}>
                        {copiedLink === l.url ? 'Copied' : 'Copy the link'}
                      </button>
                      <button className="link" onClick={() => revoke(l)}>
                        Take back
                      </button>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="muted small">Anyone who has the link can make an account until it is used up. Riders who joined stay when a link is taken back.</p>

        <h3>{riders ? `${riders.length} ${riders.length === 1 ? 'rider' : 'riders'}` : 'Riders'}</h3>
        {!riders && !error && <p className="muted">Loading…</p>}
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
                  {r.waiting ? `invited ${day(r.invited)}, has not signed in yet` : r.lastSeen ? `last signed in ${day(r.lastSeen)}` : `invited ${day(r.invited)}`}
                </span>
              </div>
              {removing === r.id ? (
                <>
                  <button className="del danger" onClick={() => remove(r)}>
                    Remove for good
                  </button>
                  <button className="del" onClick={() => setRemoving(null)}>
                    Keep
                  </button>
                </>
              ) : (
                <>
                  <button className="del start" onClick={() => again(r)} title="Give this rider a new one-time password">
                    New password
                  </button>
                  {r.id !== me && (
                    <button className="del" onClick={() => setRemoving(r.id)} aria-label={`Remove ${r.email}`}>
                      Remove
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
        <p className="muted small">Removing a rider deletes the account and everything they saved. An admin is made on the server.</p>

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
          </>
        )}
      </div>
    </div>
  );
}
