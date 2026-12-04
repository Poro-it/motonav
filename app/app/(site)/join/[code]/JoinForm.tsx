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
      const res = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, email, name, password }) });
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
