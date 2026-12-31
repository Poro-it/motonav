// The dialog that names a route or a place before it is saved (moved out of App.tsx).
import type { RefObject } from 'react';
import { t } from '@/lib/i18n';
import type { Naming } from './types';

export default function NamingDialog({
  naming,
  setNaming,
  confirmNaming,
  formRef,
}: {
  naming: Naming;
  setNaming: (n: Naming | null) => void;
  confirmNaming: () => void;
  formRef: RefObject<HTMLFormElement | null>;
}) {
  return (
    <div className="dialog-back" onClick={() => setNaming(null)}>
      <form
        className="dialog"
        ref={formRef}
        role="dialog"
        aria-modal="true"
        aria-label={naming.kind === 'route' ? t('Name this route') : t('Name this place')}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          confirmNaming();
        }}
      >
        <label>
          {naming.kind === 'route' ? t('Name this route') : t('Name this place')}
          <input
            autoFocus
            maxLength={60}
            value={naming.name}
            onChange={(e) => setNaming({ ...naming, name: e.target.value })}
          />
        </label>
        <div className="actions">
          <button type="button" className="secondary" onClick={() => setNaming(null)}>
            {t('Cancel')}
          </button>
          <button type="submit" className="primary">
            {t('Save')}
          </button>
        </div>
      </form>
    </div>
  );
}
