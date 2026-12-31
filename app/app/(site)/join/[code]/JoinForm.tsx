'use client';

import { useState } from 'react';
import { countEvent } from '@/components/Beacon';

export default function JoinForm({ code }: { code: string }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState('');
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (password.length < 10) return setHelp('Choose a password of at least 10 characters.');
    setBusy(true);
    setHelp('');
    try {
      const res = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, email, name, password, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, lang: navigator.language }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        countEvent('joined');
        location.href = '/api/auth/login?next=/app'; // on to sign in with the new account
        return;
      }
      setHelp(res.status === 429 ? 'Too many tries. Wait a minute and try again.' : (data.error ?? 'That did not work. Try again in a minute.'));
    } catch {
      setHelp('No connection. Try again when you have signal.');
    }
    setBusy(false);
  };
  return (
    <form className="join__form" onSubmit={send} noValidate>
      <label htmlFor="join-email">Email</label>
      <input id="join-email" name="email" type="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      <label htmlFor="join-name">Name</label>
      <input id="join-name" name="name" type="text" autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      <label htmlFor="join-password">Password, at least 10 characters</label>
      <input
        id="join-password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        minLength={10}
        aria-describedby="join-help"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <p className="join__help" id="join-help" aria-live="polite">
        {help}
      </p>
      <button className="btn btn--primary" type="submit" disabled={busy}>
        {busy ? 'Making your account' : 'Make my account'}
      </button>
      <p className="join__terms">
        By making an account you accept the <a href="/terms">terms</a>. The <a href="/privacy">privacy page</a> says what is kept about you.
      </p>
    </form>
  );
}

// The link has run out, or the visitor came to the landing page without one (site):
// leave an address for the next place.
export function WaitForm({ code, site }: { code?: string; site?: boolean }) {
  const [email, setEmail] = useState('');
  const [trap, setTrap] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [help, setHelp] = useState('');
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setHelp('');
    try {
      const res = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(site ? { wait: true, site: true, email, name, website: trap } : { wait: true, code, email, name }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) setDone(true);
      else setHelp(res.status === 429 ? 'Too many tries. Wait a minute and try again.' : (data.error ?? 'That did not work. Try again in a minute.'));
    } catch {
      setHelp('No connection. Try again when you have signal.');
    }
    setBusy(false);
  };
  if (done)
    return (
      <p className="join__form lead" role="status">
        You are on the waiting list. We write to {email.trim().toLowerCase()} when there is a place.
      </p>
    );
  return (
    <form className="join__form" onSubmit={send} noValidate>
      <label htmlFor="wait-email">Email</label>
      <input id="wait-email" name="email" type="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      <label htmlFor="wait-name">Name</label>
      <input id="wait-name" name="name" type="text" autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      {site && (
        // left empty by people, who never see it; a form-filling bot fills it in and is quietly ignored
        <input className="join__trap" name="website" type="text" tabIndex={-1} autoComplete="off" aria-hidden="true" value={trap} onChange={(e) => setTrap(e.target.value)} />
      )}
      <p className="join__help" id="wait-help" aria-live="polite">
        {help}
      </p>
      <button className="btn btn--primary" type="submit" disabled={busy}>
        {busy ? 'Adding you' : 'Put me on the waiting list'}
      </button>
      <p className="join__terms">
        We keep your address only to invite you. The <a href="/privacy">privacy page</a> says what is kept about you.
      </p>
    </form>
  );
}
