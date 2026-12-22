/** Each canvas owns one scene. After context restoration, rebuild it on a fresh canvas. */
export function watchTeaContext(canvas: EventTarget, showPoster: () => void, rebuild: () => void) {
  let state: 'active' | 'lost' | 'retired' = 'active';

  function lose(event: Event) {
    event.preventDefault(); // Request the browser's restoration event.
    if (state !== 'active') return;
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
    isActive: () => state === 'active',
    dispose() {
      state = 'retired';
      canvas.removeEventListener('webglcontextlost', lose);
      canvas.removeEventListener('webglcontextrestored', restore);
    },
  };
}
