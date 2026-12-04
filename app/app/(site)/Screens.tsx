'use client';

import { useEffect, useRef, useState } from 'react';

// The app's three main screens behind a segmented control. Before the script
// runs (or without it) all three show in order; after, one at a time.
export type Screen = { id: string; tab: string; title: string; line: string; facts: [string, string][]; src: string; alt: string };

export default function Screens({ screens }: { screens: Screen[] }) {
  const [ready, setReady] = useState(false);
  const [at, setAt] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => setReady(true), []);
  const go = (n: number) => {
    const next = (n + screens.length) % screens.length;
    setAt(next);
    tabs.current[next]?.focus();
  };
  return (
    <div className="screens">
      {ready && (
        <div className="seg" role="tablist" aria-label="Screens of the app">
          {screens.map((s, n) => (
            <button
              key={s.id}
              ref={(el) => {
                tabs.current[n] = el;
              }}
              type="button"
              role="tab"
              id={`tab-${s.id}`}
              aria-selected={n === at}
              aria-controls={`panel-${s.id}`}
              tabIndex={n === at ? 0 : -1}
              onClick={() => setAt(n)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight') go(n + 1);
                if (e.key === 'ArrowLeft') go(n - 1);
              }}
            >
              {s.tab}
            </button>
          ))}
        </div>
      )}
      {screens.map((s, n) => (
        <div key={s.id} className="screen" role={ready ? 'tabpanel' : undefined} id={`panel-${s.id}`} aria-labelledby={ready ? `tab-${s.id}` : undefined} hidden={ready && n !== at}>
          <figure className="shot" data-slot={`screen-${s.id}`} data-kind="product" data-alt={s.alt}>
            <img src={s.src} width={780} height={1688} alt={s.alt} loading="lazy" />
          </figure>
          <div className="screen__text">
            <h3>{s.title}</h3>
            <p>{s.line}</p>
            <dl className="facts">
              {s.facts.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      ))}
    </div>
  );
}
