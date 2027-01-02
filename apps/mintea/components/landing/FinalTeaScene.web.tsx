import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { TeaAnimation } from './finalTeaRuntime.web';

type Connection = EventTarget & { saveData?: boolean };
const connection = () => typeof navigator === 'undefined'
  ? undefined : (navigator as Navigator & { connection?: Connection }).connection;

type Playback = { paused: boolean; pause: (paused: boolean) => void };

function TeaMotion({ visible, paused, pause }: Playback & { visible: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [animation, setAnimation] = useState<TeaAnimation | null>(null);
  useEffect(() => {
    const surface = canvas.current;
    if (!surface) return;
    let disposed = false;
    let scene: TeaAnimation | null = null;
    const lost = () => {
      scene?.dispose();
      scene = null;
      setAnimation(null);
    };
    let restore: (() => void) | undefined;
    // The photograph always stays in place. Late loads and unsupported
    // canvas implementations must never cover it with a second cup.
    void import('./finalTeaRuntime.web').then(({ createTeaAnimation }) => {
      if (disposed) return;
      // Memory pressure can reset the canvas transform even when its size
      // stays unchanged. Recreate the light layer, retaining a manual pause.
      restore = () => {
        if (disposed || scene) return;
        scene = createTeaAnimation(surface);
        setAnimation(scene);
      };
      surface.addEventListener('contextlost', lost);
      surface.addEventListener('contextrestored', restore);
      restore();
    }).catch(() => { /* The still is the complete composition. */ });
    return () => {
      disposed = true;
      surface.removeEventListener('contextlost', lost);
      if (restore) surface.removeEventListener('contextrestored', restore);
      scene?.dispose();
    };
  }, []);
  useEffect(() => {
    if (!animation || paused || !visible) return;
    animation.play();
    return () => animation.pause();
  }, [animation, paused, visible]);

  function ripple(event: MouseEvent<HTMLButtonElement>) {
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    if (event.detail && width && height) {
      animation?.ripple((event.clientX - left) / width, (event.clientY - top) / height);
    } else {
      animation?.ripple();
    }
  }

  return <>
    <div className="mt-tea-effects">
      <canvas ref={canvas} className="mt-tea-light" aria-hidden="true" />
      {animation && !paused && (
        <button type="button" className="mt-tea-water" aria-label="Ripple the mint tea" onClick={ripple}
          onPointerMove={event => {
            if (event.pointerType !== 'mouse') return;
            const { left, width } = event.currentTarget.getBoundingClientRect();
            if (width) animation.highlight((event.clientX - left) / width);
          }}
          onPointerLeave={() => animation.highlight()}
          onPointerCancel={() => animation.highlight()} />
      )}
    </div>
    {animation && (
      <button type="button" className="mt-tea-toggle" aria-label={paused ? 'Resume tea animation' : 'Pause tea animation'}
        onClick={() => pause(!paused)}>
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
          <path d={paused ? 'M7 4v16l13-8Z' : 'M6 5h4v14H6zm8 0h4v14h-4z'} />
        </svg>
      </button>
    )}
  </>;
}

export function FinalTeaScene(playback: Playback) {
  const frame = useRef<HTMLDivElement>(null);
  const [saveData, setSaveData] = useState(() => !!connection()?.saveData ||
    (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-data: reduce)').matches));
  const [allowMotion, setAllowMotion] = useState(false);
  const [visibility, setVisibility] = useState<'waiting' | 'playing' | 'hidden'>('waiting');
  const [photo, setPhoto] = useState<'waiting' | 'ready' | 'missing'>('waiting');
  const [useSmall, setUseSmall] = useState(false);
  useEffect(() => {
    const target = frame.current;
    if (!target) return;
    const doc = target.ownerDocument;
    const still = window.matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
    const data = window.matchMedia('(prefers-reduced-data: reduce)');
    const network = connection();
    const preference = () => {
      setSaveData(data.matches || !!network?.saveData);
      setAllowMotion(!still.matches);
    };
    let inView = false;
    const sync = () => setVisibility(previous => inView && !doc.hidden
      ? 'playing' : previous === 'waiting' ? 'waiting' : 'hidden');
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
      const entry = entries.at(-1);
      inView = !!entry?.isIntersecting && entry.intersectionRatio >= .18;
      sync();
    }, { threshold: .18 }) : null;
    preference();
    observer?.observe(target);
    doc.addEventListener('visibilitychange', sync);
    still.addEventListener('change', preference);
    data.addEventListener('change', preference);
    network?.addEventListener('change', preference);
    return () => {
      observer?.disconnect();
      doc.removeEventListener('visibilitychange', sync);
      still.removeEventListener('change', preference);
      data.removeEventListener('change', preference);
      network?.removeEventListener('change', preference);
    };
  }, []);

  return (
    <div className="landing-final-tea-scene" data-missing={photo === 'missing' || undefined} ref={frame}>
      <div className="mt-tea-frame">
        <picture>
          {!saveData && !useSmall && (
            <source media="(min-width: 1024px), (min-resolution: 1.25dppx)" srcSet="/static/landing/tea-still-v2.webp" />
          )}
          <img className="landing-final-tea-poster" alt="" width="1672" height="941" decoding="async" loading="lazy"
            src="/static/landing/tea-still-small-v2.webp" onLoad={() => setPhoto('ready')}
            onError={({ currentTarget }) => {
              const retry = !useSmall && currentTarget.currentSrc.endsWith('/tea-still-v2.webp');
              setPhoto(retry ? 'waiting' : 'missing');
              if (retry) setUseSmall(true);
            }} />
        </picture>
        {photo === 'ready' && allowMotion && !saveData && visibility !== 'waiting' && (
          <TeaMotion {...playback} visible={visibility === 'playing'} />
        )}
      </div>
    </div>
  );
}
