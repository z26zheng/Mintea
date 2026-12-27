import { Switch as NativeSwitch, type SwitchProps } from 'react-native';
import { useTheme } from '../lib/theme';

export function Switch(props: SwitchProps) {
  const { colors } = useTheme();
  return <NativeSwitch {...props} trackColor={{ false: colors.textMuted, true: colors.accent, ...props.trackColor }} />;
}
