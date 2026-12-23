import { useEffect, useState } from 'react';
import { Dimensions, Keyboard, Platform } from 'react-native';

// Android can shrink the window when the soft keyboard opens. Keep the
// previous height at the same width so forms do not reflow around a focused
// input. A width change can be a rotation or a split-screen resize.
export function useUnobscuredWindowHeight(width: number, height: number, enabled = true) {
  const [layout, setLayout] = useState({ width, height });
  useEffect(() => {
    if (Platform.OS !== 'android' || !enabled) return;
    let frame: number | undefined;
    function measure() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      // Keyboard and dimension events can arrive in the same layout pass.
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const window = Dimensions.get('window');
        const obscured = Keyboard.isVisible();
        setLayout((previous) => {
          if (previous.width === window.width && (obscured || previous.height === window.height)) return previous;
          return { width: window.width, height: window.height };
        });
      });
    }
    const resize = Dimensions.addEventListener('change', measure);
    const hide = Keyboard.addListener('keyboardDidHide', measure);
    measure();
    return () => {
      resize.remove();
      hide.remove();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [enabled]);
  return Platform.OS === 'android' && enabled && layout.width === width ? layout.height : height;
}
