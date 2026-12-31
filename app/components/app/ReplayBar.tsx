// The bottom bar while a recorded ride is played back (moved out of App.tsx).
import type { Dispatch, SetStateAction } from 'react';
import { t } from '@/lib/i18n';
import { SPEED_BANDS, type recordingAt, type Recording } from '@/lib/rideLog';
import { clock, SPEED_COLORS } from './util';

export default function ReplayBar({
  replay,
  replayNow,
  replayS,
  setReplayS,
  playing,
  setPlaying,
  playX,
  setPlayX,
  gpxOfRecording,
  closeReplay,
}: {
  replay: Recording;
  replayNow: ReturnType<typeof recordingAt>;
  replayS: number;
  setReplayS: Dispatch<SetStateAction<number>>;
  playing: boolean;
  setPlaying: Dispatch<SetStateAction<boolean>>;
  playX: number;
  setPlayX: Dispatch<SetStateAction<number>>;
  gpxOfRecording: (id: string) => void;
  closeReplay: () => void;
}) {
  return (
    <section className="ridebar replaybar">
      <p className="note">
        <b>{replay.name}</b>, {new Date(replay.startedAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}
        {replay.test ? ` (${t('test ride')})` : ''}
      </p>
      <div className="ride-stats">
        <span>
          <b>{replayNow.kmh}</b> km/h
        </span>
        <span>
          <b>{new Date(new Date(replay.startedAt).getTime() + replayS * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</b>
        </span>
        {replayNow.ele != null && (
          <span>
            <b>{replayNow.ele}</b> {t('m up')}
          </span>
        )}
      </div>
      <input
        className="replay-slider"
        type="range"
        min={0}
        max={Math.max(1, Math.round(replay.seconds))}
        value={Math.round(replayS)}
        onChange={(e) => setReplayS(+e.target.value)}
        aria-label={t('Time in the ride')}
      />
      <p className="note">
        {t('{km} km, {moving} moving of {total}, average {avg} km/h, top {top} km/h', { km: replay.km.toFixed(1), moving: clock(replay.movingS), total: clock(replay.seconds), avg: replay.avgKmh, top: replay.maxKmh })}
      </p>
      <p className="note speed-key">
        {SPEED_COLORS.map((c, n) => (
          <span key={c}>
            <i style={{ background: c }} />
            {n < SPEED_BANDS.length ? t('under {kmh}', { kmh: SPEED_BANDS[n] }) : t('{kmh} and over', { kmh: SPEED_BANDS[n - 1] })}
          </span>
        ))}
      </p>
      <div className="actions">
        <button
          className="primary"
          onClick={() => {
            if (!playing && replayS >= replay.seconds) setReplayS(0);
            setPlaying(!playing);
          }}
        >
          {playing ? t('Pause') : t('Play')}
        </button>
        <button className="secondary" onClick={() => setPlayX(playX === 1 ? 20 : playX === 20 ? 100 : playX === 100 ? 500 : 1)} title={t('Playback speed')}>
          {playX}×
        </button>
        <button className="secondary" onClick={() => gpxOfRecording(replay.id)}>
          GPX
        </button>
        <button className="secondary" onClick={closeReplay}>
          {t('Close')}
        </button>
      </div>
    </section>
  );
}
