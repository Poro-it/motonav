// The buttons over the map: the stop toggles on the right edge with the scenery legend and road-report credit,
// and the burger, map-view and location buttons top left with the burger's menu (moved out of App.tsx).
import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { askMotion } from '@/lib/crashDetect';
import { LANGS, setLang, t, type Lang } from '@/lib/i18n';
import { GROUP_ICON, GROUPS } from './kinds';
import type { Feedback, MapKind, Me } from './types';
import { MAP_KIND_LABEL, store } from './util';
import { RIDDEN_BANDS } from './useRidden';

// The burger's menu: a plain list of buttons, not an ARIA menu: the focus goes into it when it opens,
// Escape closes it, and the focus goes back to the burger button.
export function useMenu() {
  const [menu, setMenu] = useState(false); // the burger's menu, top left
  const menuEl = useRef<HTMLDivElement>(null);
  const menuBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menu) return;
    menuEl.current?.querySelector<HTMLElement>('button, a, select')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setMenu(false);
    };
    window.addEventListener('keydown', onKey);
    const btn = menuBtn.current;
    return () => {
      window.removeEventListener('keydown', onKey);
      // back to the burger only if the focus was left in the menu (not when a sheet opened from it took it)
      setTimeout(() => {
        if (!document.activeElement || document.activeElement === document.body) btn?.focus();
      }, 0);
    };
  }, [menu]);
  return { menu, setMenu, menuEl, menuBtn };
}

export function SideToggles({
  riding,
  mapKind,
  nextMapKind,
  show,
  toggleShow,
  sceneryLayer,
  setSceneryLayer,
  sceneryHint,
  reportCredit,
  riddenOn,
  setRiddenOn,
  riddenAllowed,
}: {
  riding: boolean;
  mapKind: MapKind;
  nextMapKind: () => void;
  show: string[];
  toggleShow: (key: string) => void;
  sceneryLayer: boolean;
  setSceneryLayer: (on: boolean) => void;
  sceneryHint: string;
  reportCredit: string;
  riddenOn: boolean;
  setRiddenOn: (on: boolean) => void;
  // on trial, admins only
  riddenAllowed: boolean;
}) {
  // On a phone held upright (planning, not riding) the toggles fold behind one button: the CSS shows it there only.
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={`side-toggles ${riding ? 'riding' : ''} ${open ? 'open' : ''}`} aria-label={t('Show along the route')}>
        {!riding && (
          <button className={`side-more ${open ? 'on' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label={t('Show along the route')} title={t('Show along the route')}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
              <circle cx="16" cy="6" r="2" />
              <circle cx="10" cy="12" r="2" />
              <circle cx="18" cy="18" r="2" />
            </svg>
          </button>
        )}
        {riding && (
        <button
          className={mapKind === 'map' ? '' : 'on'} aria-pressed={!(mapKind === 'map')}
          onClick={nextMapKind}
          aria-label={t('Map view: {kind}. Tap for the next one.', { kind: t(MAP_KIND_LABEL[mapKind]) })}
          title={t('Map view: {kind}', { kind: t(MAP_KIND_LABEL[mapKind]) })}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
            <path d="M12 3l9 5-9 5-9-5z" />
            <path d="M3 12l9 5 9-5" />
            <path d="M3 16l9 5 9-5" />
          </svg>
        </button>
        )}
        {GROUPS.map((g) => (
          <button
            key={g.key}
            className={show.includes(g.key) ? 'on' : ''}
            style={{ color: show.includes(g.key) ? g.color : undefined }}
            onClick={() => toggleShow(g.key)}
            aria-pressed={show.includes(g.key)}
            aria-label={t(g.label)}
            title={t(g.label)}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
              {GROUP_ICON[g.key]}
            </svg>
          </button>
        ))}
        <button
          className={`scenery-toggle ${sceneryLayer ? 'on' : ''}`}
          style={{ color: sceneryLayer ? '#39c6a5' : undefined }}
          onClick={() => {
            store('motonav.sceneryLayer', { on: !sceneryLayer });
            setSceneryLayer(!sceneryLayer);
          }}
          aria-pressed={sceneryLayer}
          aria-label={t('Colour roads by scenery')}
          title={t('Colour roads by scenery')}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
            <path d="M2 19l6.5-10 4 6 3-4.5L22 19z" />
            <circle cx="17" cy="6" r="2" />
          </svg>
        </button>
        {riddenAllowed && (<button
          className={riddenOn ? 'on' : ''}
          style={{ color: riddenOn ? RIDDEN_BANDS[2].color : undefined }}
          onClick={() => setRiddenOn(!riddenOn)}
          aria-pressed={riddenOn}
          aria-label={t('My ridden roads')}
          title={t('My ridden roads')}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
            <path d="M4 20c3-1 4-4 6-8s4-7 10-8" />
            <path d="M4 15c2-.5 3-2 4-4" strokeDasharray="2 3" />
            <circle cx="19.5" cy="4" r="1.5" />
          </svg>
        </button>)}
      </div>

      {sceneryLayer && !riding && (
        <div className="scenery-legend">
          <span>{t('Scenery')}</span>
          <i />
          <span>{sceneryHint || t('plain → scenic')}</span>
        </div>
      )}

      {reportCredit && !riding && <p className="report-credit">{t('Road reports:')} {reportCredit}</p>}
    </>
  );
}

export function MapMenu({
  riding,
  menu,
  setMenu,
  menuEl,
  menuBtn,
  mapKind,
  nextMapKind,
  locate,
  openSaved,
  me,
  setGroupOpen,
  roadReports,
  setRoadReports,
  crashOn,
  setCrashOn,
  setMessage,
  setCrashTest,
  setFeedback,
  buildings,
  setBuildings,
  lang,
  signOut,
}: {
  riding: boolean;
  menu: boolean;
  setMenu: Dispatch<SetStateAction<boolean>>;
  menuEl: RefObject<HTMLDivElement | null>;
  menuBtn: RefObject<HTMLButtonElement | null>;
  mapKind: MapKind;
  nextMapKind: () => void;
  locate: () => void;
  openSaved: () => void;
  me: Me | null;
  setGroupOpen: (open: boolean) => void;
  roadReports: boolean;
  setRoadReports: (on: boolean) => void;
  crashOn: boolean;
  setCrashOn: (on: boolean) => void;
  setMessage: (text: string) => void;
  setCrashTest: (on: boolean) => void;
  setFeedback: (f: Feedback | null) => void;
  buildings: boolean;
  setBuildings: (on: boolean) => void;
  lang: Lang;
  signOut: () => void;
}) {
  return (
    <>
      {!riding && (
        <div className="map-top">
          <button ref={menuBtn} className={menu ? 'on' : ''} onClick={() => setMenu(!menu)} aria-label={t('Menu')} title={t('Menu')} aria-expanded={menu} aria-controls="map-menu">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>
          <button
            className={mapKind === 'map' ? '' : 'on'} aria-pressed={!(mapKind === 'map')}
            onClick={nextMapKind}
            aria-label={t('Map view: {kind}. Tap for the next one.', { kind: t(MAP_KIND_LABEL[mapKind]) })}
            title={t('Map view: {kind}', { kind: t(MAP_KIND_LABEL[mapKind]) })}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
              <path d="M12 3l9 5-9 5-9-5z" />
              <path d="M3 12l9 5 9-5" />
              <path d="M3 16l9 5 9-5" />
            </svg>
          </button>
          <button onClick={locate} aria-label={t('Use my location')} title={t('Use my location')}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
            </svg>
          </button>
        </div>
      )}
      {menu && !riding && (
        <>
          <button className="menu-shade" aria-label={t('Close')} onClick={() => setMenu(false)} />
          <div className="map-menu" id="map-menu" ref={menuEl} aria-label={t('Menu')} role="group">
            <button className="saved-btn" onClick={() => { setMenu(false); openSaved(); }}>
              {t('Saved')}
            </button>
            {me && (
              <a href="/app/account">
                {me.admin ? t('Admin') : t('Account')}
              </a>
            )}
            {me?.admin && (
              <button onClick={() => { setMenu(false); setGroupOpen(true); }}>
                {t('Friends and group ride')}
              </button>
            )}
            {me?.admin && (
              <button
                aria-pressed={roadReports}
                onClick={() => {
                  store('motonav.roadReports', { on: !roadReports });
                  setRoadReports(!roadReports);
                  setMenu(false);
                }}
              >
                {roadReports ? t('Hide road works and accidents') : t('Show road works and accidents')}
              </button>
            )}
            {me?.admin && me.signedIn && (
              <button
                aria-pressed={crashOn}
                onClick={async () => {
                  setMenu(false);
                  if (crashOn) {
                    store('motonav.crash', { on: false });
                    return setCrashOn(false);
                  }
                  // an iPhone gives motion readings only when asked from a tap, so it is asked here
                  if (!(await askMotion())) return setMessage(t('This phone gives the page no motion readings, so a fall cannot be noticed.'));
                  store('motonav.crash', { on: true });
                  setCrashOn(true);
                  setMessage(t('Crash detection is on for rides on this phone. It works with the ride on screen. Name the person to tell under Account.'));
                }}
              >
                {crashOn ? t('Crash detection: on') : t('Crash detection: off')}
              </button>
            )}
            {me?.admin && me.signedIn && crashOn && (
              <button onClick={() => { setMenu(false); setCrashTest(true); }}>
                {t('Try the crash alarm')}
              </button>
            )}
            <button onClick={() => { setMenu(false); setFeedback({ kind: 'bug', text: '', sent: '' }); }}>
              {t('Feedback')}
            </button>
            <button
              aria-pressed={buildings}
              onClick={() => {
                setBuildings(!buildings);
                store('motonav.buildings', { on: !buildings });
              }}
            >
              {buildings ? t('Buildings: shown') : t('Buildings: hidden')}
            </button>
            {me?.admin && (
              <label className="menu-lang">
                <span>{t('Language')}</span>
                <select value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
                  {LANGS.map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {me?.signedIn && (
              <button onClick={signOut}>
                {t('Sign out')}
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}
