// Small page-level effects of the app screen (moved out of App.tsx).
import { useEffect, useState, type RefObject } from 'react';

// Upgrades: 'since' = the app was upgraded since this rider's last visit; 'reload' = while it was open.
export function useUpgradeCheck() {
  const [upgraded, setUpgraded] = useState<'' | 'since' | 'reload'>('');
  useEffect(() => {
    let mine = '';
    const ask = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch('/api/version', { cache: 'no-store' });
        const id: string = res.ok ? ((await res.json()).id ?? '') : '';
        if (!id) return;
        if (!mine) {
          mine = id;
          const last = localStorage.getItem('motonav.build');
          if (last && last !== id) setUpgraded('since');
          localStorage.setItem('motonav.build', id);
        } else if (id !== mine) setUpgraded('reload');
      } catch {
        /* no signal: asked again later */
      }
    };
    void ask();
    const timer = setInterval(ask, 300_000);
    document.addEventListener('visibilitychange', ask);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', ask);
    };
  }, []);
  return { upgraded, setUpgraded };
}

// CSS variables for the map buttons: the panel's height, and the ride bar's while riding.
export function usePanelHeights(panelEl: RefObject<HTMLElement | null>) {
  // The panel's height, for the map buttons that must stay clear of it.
  useEffect(() => {
    const el = panelEl.current;
    if (!el) return;
    const set = () => document.documentElement.style.setProperty('--panel-h', `${el.offsetHeight}px`);
    set();
    const watch = new ResizeObserver(set);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // While riding: how much room the map buttons have between the turn banner
  // and the bottom panel, which grows and shrinks with its lines.
  useEffect(() => {
    const set = () => {
      const bar = document.querySelector('.ridebar') as HTMLElement | null;
      document.documentElement.style.setProperty('--ridebar-h', `${bar?.offsetHeight ?? 0}px`);
    };
    set();
    const watch = new MutationObserver(set);
    watch.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', set);
    return () => {
      watch.disconnect();
      window.removeEventListener('resize', set);
    };
  }, []);
}
