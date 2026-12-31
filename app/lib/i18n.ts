// The app's texts in other languages.
//
// A text is written in English where it is used, wrapped in t(): the English
// text is the key. A language is a list from English to that language
// (lib/lang/*.ts); a text missing from the list is shown in English. Values
// that change go in as {name}: t('Fuel in {dist}', { dist: '12 km' }).
//
// The choice is kept in this browser. Nothing here needs React, so the server
// can import it too (it then always answers in English).
import { et } from './lang/et';
import { fi } from './lang/fi';

export type Lang = 'en' | 'et' | 'fi';
export const LANGS: [Lang, string][] = [
  ['en', 'English'],
  ['et', 'Eesti'],
  ['fi', 'Suomi'],
];
const LISTS: Record<Lang, Record<string, string> | null> = { en: null, et, fi };
const KEY = 'motonav.lang';
const known = (v: unknown): v is Lang => v === 'en' || v === 'et' || v === 'fi';

// The language chosen in this browser, or null when none was.
export function storedLang(): Lang | null {
  try {
    const v = localStorage.getItem(KEY);
    return known(v) ? v : null;
  } catch {
    return null; // the server, or a private window
  }
}

let lang: Lang = storedLang() ?? 'en';
const listeners = new Set<() => void>();
const apply = (next: Lang) => {
  lang = next;
  if (typeof document !== 'undefined') document.documentElement.lang = next;
  listeners.forEach((fn) => fn());
};

export const getLang = () => lang;
export const subscribeLang = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export function setLang(next: Lang) {
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* not remembered */
  }
  apply(next);
}
// Back to English, and nothing remembered.
export function clearLang() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing was kept */
  }
  if (lang !== 'en') apply('en');
}
// The phone's own language, when it is one of ours.
export function browserLang(): Lang {
  const v = typeof navigator === 'undefined' ? '' : (navigator.language ?? '').slice(0, 2).toLowerCase();
  return known(v) ? v : 'en';
}

export function t(text: string, vars?: Record<string, string | number>): string {
  const s = LISTS[lang]?.[text] ?? text;
  return vars ? s.replace(/\{(\w+)\}/g, (all, name: string) => (name in vars ? String(vars[name]) : all)) : s;
}
