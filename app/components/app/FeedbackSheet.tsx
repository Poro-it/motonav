// Feedback: a bug or a wish, sent to the people who run MotoNav (moved out of App.tsx).
import { useEffect, useState, type RefObject } from 'react';
import { t } from '@/lib/i18n';
import type { Feedback } from './types';
import { FEEDBACK_DRAFT } from './util';

// The sheet's state and sending. `page` says where in the app the rider was; `signIn` is used when the session ran out.
export function useFeedback({ page, signIn }: { page: () => string; signIn: () => void }) {
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  // feedback typed before the session ran out comes back after signing in again
  useEffect(() => {
    try {
      const draft = JSON.parse(sessionStorage.getItem(FEEDBACK_DRAFT) ?? 'null');
      sessionStorage.removeItem(FEEDBACK_DRAFT);
      if (draft && typeof draft.text === 'string' && draft.text.trim())
        setFeedback({ kind: draft.kind === 'feature' ? 'feature' : 'bug', text: draft.text.slice(0, 4000), sent: t('You are signed in again. Your text is still here: send it now.') });
    } catch {
      /* nothing kept */
    }
  }, []);
  const sendFeedback = async () => {
    if (!feedback) return;
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: feedback.kind, text: feedback.text, page: page() }),
      });
      if (res.status === 401) {
        // the session ran out: the text is kept for after signing in again, not thrown away
        try {
          sessionStorage.setItem(FEEDBACK_DRAFT, JSON.stringify({ kind: feedback.kind, text: feedback.text }));
        } catch {
          /* storage blocked: nothing more to do */
        }
        return signIn();
      }
      const data = await res.json();
      setFeedback(res.ok ? { kind: feedback.kind, text: '', sent: t('Thank you. It has been sent.') } : { ...feedback, sent: data.error ?? t('Could not send that') });
    } catch {
      setFeedback({ ...feedback, sent: t('No connection. Your text is still here: send it when you have signal.') });
    }
  };
  return { feedback, setFeedback, sendFeedback };
}

export default function FeedbackSheet({
  feedback,
  setFeedback,
  sendFeedback,
  sheetRef,
}: {
  feedback: Feedback;
  setFeedback: (f: Feedback | null) => void;
  sendFeedback: () => void;
  sheetRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={t('Feedback')} ref={sheetRef}>
      <header>
        <h2>{t('Feedback')}</h2>
        <button className="link" onClick={() => setFeedback(null)}>
          {t('Close')}
        </button>
      </header>
      <div className="overlay-body">
        <div className="seg">
          <button className={feedback.kind === 'bug' ? 'on' : ''} aria-pressed={feedback.kind === 'bug'} onClick={() => setFeedback({ ...feedback, kind: 'bug' })}>
            {t('Something is wrong')}
          </button>
          <button className={feedback.kind === 'feature' ? 'on' : ''} aria-pressed={feedback.kind === 'feature'} onClick={() => setFeedback({ ...feedback, kind: 'feature' })}>
            {t('I wish it could')}
          </button>
        </div>
        <textarea
          className="feedback-text"
          rows={7}
          maxLength={4000}
          autoFocus
          aria-label={t('Feedback')}
          placeholder={feedback.kind === 'bug' ? t('What happened, and where were you in the app?') : t('What should MotoNav do?')}
          value={feedback.text}
          onChange={(e) => setFeedback({ ...feedback, text: e.target.value, sent: '' })}
        />
        {feedback.sent && (
          <p className="note" role="status">
            {feedback.sent}
          </p>
        )}
        <div className="actions">
          <button className="primary" disabled={feedback.text.trim().length < 3} onClick={sendFeedback}>
            {t('Send')}
          </button>
        </div>
      </div>
    </div>
  );
}
