'use client';

import { useEffect } from 'react';

// Tells our own server that this page was opened, and how long it was really
// in view. Nothing is kept in the browser: no cookie, no id in storage. The
// server counts visitors with a hash that changes every day (lib/sitestats.ts).
const id = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
const send = (body: Record<string, unknown>) => {
  try {
    void fetch('/api/v', { method: 'POST', keepalive: true, credentials: 'omit', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) }).catch(() => {});
  } catch {
    /* counting never gets in the way */
  }
};

// A named thing that happened (an account made, a ride started): a count, nothing about who.
export const countEvent = (name: string) => send({ k: 'event', p: name });

export default function Beacon() {
  useEffect(() => {
    const pid = id();
    let shown = 0;
    let since = document.visibilityState === 'visible' ? Date.now() : 0;
    const inView = () => shown + (since ? Date.now() - since : 0);
    // a page that does not exist is counted apart, with its address, so the admin screen shows where people fail
    send({ k: document.querySelector('[data-missing]') ? 'missing' : 'view', pid, p: location.pathname, l: document.documentElement.lang || navigator.language, r: document.referrer, u: new URLSearchParams(location.search).get('utm_source') ?? '' });
    const visibility = () => {
      if (document.visibilityState === 'visible') since ||= Date.now();
      else {
        shown = inView();
        since = 0;
        send({ k: 'leave', pid, ms: shown });
      }
    };
    const leave = () => {
      if (since) send({ k: 'leave', pid, ms: inView() });
    };
    document.addEventListener('visibilitychange', visibility);
    addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      removeEventListener('pagehide', leave);
    };
  }, []);
  return null;
}
