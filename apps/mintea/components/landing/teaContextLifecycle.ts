/** Each canvas owns one scene. After context restoration, rebuild it on a fresh canvas. */
export function watchTeaContext(canvas: EventTarget, showPoster: () => void, rebuild: () => void) {
  let state: 'waiting' | 'presented' | 'lost' | 'retired' = 'waiting';
  const isActive = () => state === 'waiting' || state === 'presented';

  function lose(event: Event) {
    event.preventDefault(); // Request the browser's restoration event.
    if (!isActive()) return;
    state = 'lost';
    showPoster();
  }

  function restore() {
    if (state !== 'lost') return;
    state = 'retired';
    rebuild();
  }

  canvas.addEventListener('webglcontextlost', lose);
  canvas.addEventListener('webglcontextrestored', restore);
  return {
    isActive,
    // The settled poster has already entered view when progress is positive.
    // Present the first animated frame before the next approach to the scene.
    allowsFrame: (progress: number) => state === 'presented' || (state === 'waiting' && progress === 0),
    present() {
      if (state !== 'waiting') return false;
      state = 'presented';
      return true;
    },
    dispose() {
      state = 'retired';
      canvas.removeEventListener('webglcontextlost', lose);
      canvas.removeEventListener('webglcontextrestored', restore);
    },
  };
}
