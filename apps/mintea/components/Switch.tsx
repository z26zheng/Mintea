import { Platform, Switch as NativeSwitch, type SwitchProps } from 'react-native';
import { useTheme } from '../lib/theme';

// Android's native switch measures just the track and thumb. Give its
// existing control the full touch target without adding a second action.
const androidTarget = { minHeight: 48, minWidth: 48 };

export function Switch(props: SwitchProps) {
  const { colors } = useTheme();
  const android = Platform.OS === 'android';
  return (
    <NativeSwitch
      {...props}
      style={android ? [props.style, androidTarget] : props.style}
      thumbColor={android && props.thumbColor === undefined ? (props.value ? colors.onPrimary : colors.surface) : props.thumbColor}
      trackColor={{ false: colors.textMuted, true: colors.accent, ...props.trackColor }}
    />
  );
}
