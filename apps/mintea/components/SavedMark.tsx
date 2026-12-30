import { useLayoutEffect, useState } from 'react';
import { Animated, Easing, Platform } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useMotionAllowed } from '../lib/useMotionAllowed';
import { palette } from '../lib/theme';

export function SavedMark({ small = false }: { small?: boolean }) {
  const animate = useMotionAllowed(true, true);
  const [scale] = useState(() => new Animated.Value(1));
  useLayoutEffect(() => {
    if (!animate) return;
    scale.setValue(0.8);
    const animation = Animated.timing(scale, {
      toValue: 1, duration: 190, easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web', isInteraction: false,
    });
    animation.start();
    return () => {
      animation.stop();
      scale.setValue(1);
    };
  }, [animate, scale]);

  return (
    <Animated.View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ transform: [{ scale }] }}
      className={`shrink-0 items-center justify-center rounded-full bg-mint-200 ${small ? 'h-6 w-6' : 'h-8 w-8'}`}>
      <Ionicons name="checkmark" size={small ? 17 : 22} color={palette.mint[800]} />
    </Animated.View>
  );
}
