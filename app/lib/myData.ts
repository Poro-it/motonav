// A copy of the rider's data as one file: what the server holds, plus what
// this browser keeps. Used by the app's Saved screen and the account page.
import { t } from './i18n';

export async function downloadMyData(): Promise<'ok' | 'signin' | { error: string }> {
  try {
    const res = await fetch('/api/me/export');
    if (res.status === 401) return 'signin';
    if (!res.ok) return { error: (await res.json().catch(() => ({}))).error ?? t('Could not collect your data') };
    const data = await res.json();
    const device: Record<string, unknown> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith('motonav.')) continue;
      const raw = localStorage.getItem(k) ?? '';
      try {
        device[k] = JSON.parse(raw);
      } catch {
        device[k] = raw;
      }
    }
    data.onThisDevice = { about: t('Kept only in this browser, never sent to the server: your bikes, settings and Iron Butt log.'), ...device };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
    a.download = `motonav-data-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    return 'ok';
  } catch {
    return { error: t('Could not collect your data: no connection') };
  }
}
