import { memo, useEffect, useId, useRef } from 'react';
import { monogram, filledLeaf } from '../../assets/mintea-mark.json';

// No idle frame loop. The only JS-driven motion follows the pointer, once
// per frame. Pause it together with all CSS movement outside the viewport.
export function useFeatureMotion(paused: boolean) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const stage = root.current;
    if (!stage || paused) return;
    const art = stage.querySelector<HTMLElement>('.mt-feature-art');
    const example = stage.querySelector<HTMLElement>('.mt-example-stage');
    if (!art || !example) return;
    const doc = stage.ownerDocument;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let inView = typeof IntersectionObserver !== 'function';
    let frame = 0;
    let pointerX = 0;
    let pointerY = 0;
    const reset = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      art.style.removeProperty('--drift-x');
      art.style.removeProperty('--drift-y');
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      pointerX = event.clientX;
      pointerY = event.clientY;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const bounds = stage.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        const x = (pointerX - bounds.left) / bounds.width - .5;
        const y = (pointerY - bounds.top) / bounds.height - .5;
        art.style.setProperty('--drift-x', (x * 38).toFixed(1) + 'px');
        art.style.setProperty('--drift-y', (y * 28).toFixed(1) + 'px');
      });
    };
    const stop = () => {
      delete stage.dataset.playing;
      stage.removeEventListener('pointermove', move);
      stage.removeEventListener('pointerleave', reset);
      reset();
    };
    const sync = () => {
      if (!inView || doc.hidden || motion.matches) return stop();
      stage.dataset.playing = 'true';
      stage.addEventListener('pointermove', move, { passive: true });
      stage.addEventListener('pointerleave', reset);
    };
    // The controls can fill a short screen. Start the entrance when part
    // of the illustration arrives, not when its navigation first appears.
    // Keep it stable near the edge until it has actually left the screen.
    const observer = inView ? null : new IntersectionObserver(entries => {
      const last = entries.at(-1);
      if (!last?.isIntersecting) inView = false;
      else if (last.intersectionRatio >= .12) inView = true;
      sync();
    }, { threshold: [0, .12] });
    observer?.observe(example);
    doc.addEventListener('visibilitychange', sync);
    motion.addEventListener('change', sync);
    sync();
    return () => {
      stop();
      observer?.disconnect();
      doc.removeEventListener('visibilitychange', sync);
      motion.removeEventListener('change', sync);
    };
  }, [paused]);
  return root;
}

function Medallion() {
  const id = useId();
  const metal = 'url(#' + id + '-metal)';
  return (
    <svg viewBox="0 0 120 120" fill="none">
      <defs>
        <linearGradient id={id + '-metal'} x1="0" y1="0" x2="1" y2=".8">
          <stop stopColor="#815322" /><stop offset=".19" stopColor="#fce4a1" />
          <stop offset=".31" stopColor="#fffcda" /><stop offset=".52" stopColor="#c78636" />
          <stop offset=".7" stopColor="#f8d982" /><stop offset=".82" stopColor="#fff3bd" />
          <stop offset="1" stopColor="#c28530" />
        </linearGradient>
        <radialGradient id={id + '-face'} cx=".32" cy=".17" r=".91">
          <stop stopColor="#fff2b6" /><stop offset=".65" stopColor="#efbd61" /><stop offset="1" stopColor="#bd7828" />
        </radialGradient>
      </defs>
      <circle cx="60" cy="64" r="55" fill="#945715" stroke="#65400d" />
      <circle cx="60" cy="63" r="54" stroke={metal} strokeWidth="3" strokeDasharray="1 2" />
      <circle cx="60" cy="56" r="55" fill={metal} stroke="#fff6c0" />
      <circle cx="60" cy="56" r="50" fill={'url(#' + id + '-face)'} stroke="#905d18" strokeWidth="1.5" />
      <circle cx="60" cy="56" r="46" stroke={metal} strokeDasharray="1.25 2.6" strokeWidth="5" />
      <circle cx="60" cy="56" r="41" stroke="#9b6024" strokeOpacity=".56" />
      <g transform="translate(17 22) scale(1.32)" strokeLinecap="round" strokeLinejoin="round">
        <path d={monogram.path} stroke="#995715" strokeWidth={monogram.width + .9} transform="translate(0 1.2)" />
        <path d={filledLeaf} fill="#995715" transform="translate(0 1.2)" />
        <path d={monogram.path} stroke={metal} strokeWidth={monogram.width} />
        <path d={filledLeaf} fill={metal} />
      </g>
    </svg>
  );
}

// Two fine engraved bands weave behind the examples. The foil and the
// foreground medallions travel at different depths as the reader moves.
export const FeatureArt = memo(function FeatureArt() {
  const ink = useId();
  return (
    <div className="mt-feature-art" aria-hidden="true">
      <svg className="mt-foil" viewBox="0 0 800 700" fill="none" stroke={'url(#' + ink + ')'}>
        <defs>
          <linearGradient id={ink} gradientUnits="userSpaceOnUse" x1="-270" x2="240" y1="0" y2="0">
            <stop stopColor="currentColor" stopOpacity="0" />
            <stop offset=".44" stopColor="currentColor" stopOpacity=".56" />
            <stop offset="1" stopColor="currentColor" />
          </linearGradient>
        </defs>
        {Array.from({ length: 32 }, (_, i) => (
          <path key={i} strokeWidth=".9"
            d={'M-270 ' + (590 + i * 6) + 'C' + (160 - i * 8) + ' ' + (570 - i * 14) +
              ' 250 ' + (945 - i * 18) + ' 565 ' + (365 + i * 5) + 'S' + (900 + i * 9) + ' 135 1110 -195'} />
        ))}
      </svg>
      <div className="mt-foil-halo">
        <svg viewBox="0 0 800 720" fill="none" stroke="currentColor">
          {Array.from({ length: 24 }, (_, i) => (
            <ellipse key={i} cx="400" cy="360" rx={327 + i * 4.3} ry={202 + i * 4.4}
              transform={'rotate(' + (-53 + i * 1.91) + ' 400 360)'} />
          ))}
        </svg>
      </div>
      <i className="mt-folio-back" />
      <i className="mt-folio-front" />
      <div className="mt-token mt-token-near"><Medallion /></div>
      <div className="mt-token mt-token-far"><Medallion /></div>
    </div>
  );
});
