import { useEffect, useState } from 'react';

export function useWebVisualViewport(enabled: boolean) {
  const [bounds, setBounds] = useState<{
    position: 'absolute'; top: number; left: number; width: number; height: number;
  }>();

  useEffect(() => {
    if (!enabled) return;
    const viewport = window.visualViewport;
    if (!viewport) return;
    // A web modal fills the layout viewport, which can stay the same
    // size when the on-screen keyboard resizes or pans the visible area.
    const update = () => {
      const { width, height, offsetTop, offsetLeft } = viewport;
      setBounds({ position: 'absolute', top: offsetTop, left: offsetLeft, width, height });
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, [enabled]);

  return enabled ? bounds : undefined;
}
