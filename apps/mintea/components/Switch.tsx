import { Platform, Switch as NativeSwitch, type SwitchProps } from 'react-native';
import { palette, useTheme } from '../lib/theme';

// Android's native switch measures just the track and thumb. Give its
// existing control the full touch target without adding a second action.
const androidTarget = { minHeight: 48, minWidth: 48 };

export function Switch(props: SwitchProps) {
  const { colors, isDark } = useTheme();
  const android = Platform.OS === 'android';
  // On Android the thumb extends beyond the track. It needs to stand out
  // against the surrounding panel as well as the track in night mode.
  const track = android && isDark
    ? { false: palette['field-outline'], true: palette.mint[500] }
    : { false: colors.textMuted, true: colors.accent };
  return (
    <NativeSwitch
      {...props}
      style={android ? [props.style, androidTarget] : props.style}
      thumbColor={android && props.thumbColor === undefined ? palette.white : props.thumbColor}
      trackColor={{ ...track, ...props.trackColor }}
    />
  );
}
