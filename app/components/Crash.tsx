'use client';

// Crash alert on the phone: watches the motion sensors during a ride
// (lib/crashDetect.ts), asks "are you OK?" with a countdown when a fall is
// suspected, and tells the server, which tells the group ride and the rider's
// emergency contact when no answer comes (lib/crash.ts).
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { t } from '@/lib/i18n';
import { watchCrash, type CrashWatch } from '@/lib/crashDetect';
import { inApp } from '@/lib/native';

const COUNT_S = 60;
export type CrashFeed = (lon: number, lat: number, speedMs: number | null) => void;

// Sent until it gets through or a minute has passed: at a crash site the signal may come and go.
async function send(body: unknown) {
  for (let i = 0; i < 12; i++) {
    try {
      const res = await fetch('/api/crash', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.ok || res.status < 500) return res.ok;
    } catch {
      /* no signal: try again */
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  return false;
}

export default function Crash({ on, riding, feed, say, test, onTestDone }: {
  on: boolean; // the rider switched crash detection on
  riding: boolean;
  feed: RefObject<CrashFeed>; // the ride's positions come in through this
  say: (text: string, urgent?: boolean) => void;
  test: boolean; // show the alarm as a trial: nothing is sent
  onTestDone: () => void;
}) {
  // what is on screen: the question with its countdown, or the note that the alarm went out
  const [ask, setAsk] = useState<{ until: number; trial: boolean } | null>(null);
  const [out, setOut] = useState<{ sent: boolean; trial: boolean } | null>(null);
  const [left, setLeft] = useState(COUNT_S);
  const here = useRef<[number, number] | null>(null);
  const watch = useRef<CrashWatch | null>(null);
  const sayRef = useRef(say);
  sayRef.current = say;

  const place = () => (here.current ? { lon: here.current[0], lat: here.current[1] } : null);
  const begin = useCallback((trial: boolean) => {
    setOut(null);
    setLeft(COUNT_S);
    setAsk({ until: Date.now() + COUNT_S * 1000, trial });
    sayRef.current(t('Did you fall? Tap the screen if you are OK.'), true);
    const p = place();
    if (!trial && p) void send({ action: 'suspect', ...p });
  }, []);

  // the sensors, while riding with detection on
  useEffect(() => {
    // in the Android app the ride service watches instead, also with the screen locked
    if (!on || !riding || inApp()) return;
    const w = watchCrash({
      suspect: () => {
        const p = place();
        if (p) void send({ action: 'suspect', ...p });
      },
      lapse: () => void send({ action: 'ok' }),
      confirm: () => begin(false),
    });
    watch.current = w;
    feed.current = (lon, lat, v) => {
      here.current = [lon, lat];
      w?.point(v);
    };
    return () => {
      w?.stop();
      watch.current = null;
      feed.current = () => {};
    };
  }, [on, riding, feed, begin]);

  // an alarm of mine that is still out (the page was reloaded, or the server raised it by itself)
  useEffect(() => {
    if (!on) return;
    fetch('/api/crash')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.raised) setOut({ sent: true, trial: false });
      })
      .catch(() => {});
  }, [on]);

  useEffect(() => {
    if (test) begin(true);
  }, [test, begin]);

  // the countdown, with a beep every second that gets more urgent
  useEffect(() => {
    if (!ask) return;
    let audio: AudioContext | null = null;
    try {
      audio = new AudioContext();
    } catch {
      /* no sound on this device: the screen and the voice still ask */
    }
    const beep = (s: number) => {
      if (!audio) return;
      try {
        const o = audio.createOscillator();
        const g = audio.createGain();
        o.frequency.value = s <= 10 ? 1320 : 880;
        g.gain.value = 0.5;
        o.connect(g).connect(audio.destination);
        o.start();
        o.stop(audio.currentTime + (s <= 10 ? 0.35 : 0.15));
      } catch {
        /* the next beep may work */
      }
    };
    const id = setInterval(() => {
      const s = Math.max(0, Math.ceil((ask.until - Date.now()) / 1000));
      setLeft(s);
      beep(s);
      if (s === 30) sayRef.current(t('Tap the screen if you are OK.'), true);
      if (s > 0) return;
      clearInterval(id);
      setAsk(null);
      setOut({ sent: false, trial: ask.trial });
      if (ask.trial) return void setOut({ sent: true, trial: true });
      sayRef.current(t('Telling your group and your emergency contact.'), true);
      void send({ action: 'raise' }).then((ok) => setOut((o) => (o ? { ...o, sent: ok } : o)));
    }, 1000);
    return () => {
      clearInterval(id);
      void audio?.close().catch(() => {});
    };
  }, [ask]);

  const fine = () => {
    const trial = ask?.trial ?? out?.trial ?? false;
    setAsk(null);
    setOut(null);
    watch.current?.resume();
    if (trial) return onTestDone();
    void send({ action: 'ok' });
  };

  if (!ask && !out) return null;
  return (
    <div className="fall" role="alertdialog" aria-modal="true" aria-labelledby="fall-title">
      {ask ? (
        <>
          <h2 id="fall-title">{t('Did you fall?')}</h2>
          <p className="fall-count" aria-live="off">
            {left}
          </p>
          <p>{ask.trial ? t('This is a trial: nobody is told.') : t('When the count reaches zero, your group ride and your emergency contact are told where you are.')}</p>
        </>
      ) : (
        <>
          <h2 id="fall-title">{out!.trial ? t('Trial over') : out!.sent ? t('Help has been told') : t('Telling them now')}</h2>
          <p>
            {out!.trial
              ? t('In a real alarm your group ride and your emergency contact would now be told where you are.')
              : out!.sent
                ? t('Your group ride and your emergency contact know where you are. MotoNav has not called the rescue service: call 112 if you need it.')
                : t('No connection yet. The phone keeps trying. Call 112 if you need help.')}
          </p>
        </>
      )}
      <button className="fall-ok" autoFocus onClick={fine}>
        {out?.trial ? t('Close') : t('I am OK')}
      </button>
    </div>
  );
}
