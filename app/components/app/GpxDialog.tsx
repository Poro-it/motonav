// Taking a route as GPX (on trial, admins): asked once, with "Count as ridden",
// from the planner and from Saved. Other riders get the file straight away.
import type { RefObject } from 'react';
import { t } from '@/lib/i18n';

export type GpxAsk = { name: string; make: (counted: boolean) => void };

export default function GpxDialog({
  ask,
  counted,
  setCounted,
  close,
  formRef,
}: {
  ask: GpxAsk;
  counted: boolean;
  setCounted: (on: boolean) => void;
  close: () => void;
  formRef: RefObject<HTMLFormElement | null>;
}) {
  return (
    <div className="dialog-back" onClick={close}>
      <form
        className="dialog"
        ref={formRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('GPX of {name}', { name: ask.name })}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          close();
          ask.make(counted);
        }}
      >
        <p>{t('GPX of {name}', { name: ask.name })}</p>
        <label className="toggle count-ridden">
          <input type="checkbox" checked={counted} onChange={(e) => setCounted(e.target.checked)} />
          <span>{t('Count as ridden')}</span>
        </label>
        <p className="muted small">{t('Taking the GPX keeps this route in your ridden roads. Untick it later under Saved, Recorded rides, if the ride did not happen.')}</p>
        <div className="actions">
          <button type="button" className="secondary" onClick={close}>
            {t('Cancel')}
          </button>
          <button type="submit" className="primary" autoFocus>
            {t('Make GPX')}
          </button>
        </div>
      </form>
    </div>
  );
}
