import { useEffect, useState, type Ref } from 'react';
import { AppState, Pressable, Text, TextInput, View, type TextInputProps } from 'react-native';
import { DecorativeIcon, Field } from '../ui';
import { useTheme } from '../../lib/theme';
import { authKeyboardSubmit } from './AuthFrame';
import { useClearOnLeave } from './useClearOnLeave';

export function AuthPasswordField({ label, error, description, narrowWebForm = false, ref, ...props }: TextInputProps & {
  label: string;
  error?: string | undefined;
  description?: string;
  narrowWebForm?: boolean;
  ref?: Ref<TextInput>;
}) {
  const [visible, setVisible] = useState(false);
  const { colors } = useTheme();
  const disabled = props.editable === false;
  const revealed = visible && !disabled;
  const toggleSurface = disabled ? 'bg-ink-100 dark:bg-ink-800' : 'bg-white hover:bg-ink-100 dark:bg-ink-900 dark:hover:bg-ink-800';
  useClearOnLeave(() => setVisible(false));
  useEffect(() => {
    if (!props.value || disabled) setVisible(false);
  }, [props.value, disabled]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') setVisible(false);
    });
    return () => subscription.remove();
  }, []);

  return (
    <Field
      {...authKeyboardSubmit}
      {...props}
      {...(error ? { error } : {})}
      {...(description ? { description } : {})}
      ref={ref}
      label={label}
      secureTextEntry={!revealed}
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      accessory={(
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${revealed ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          accessibilityState={{ disabled }} disabled={disabled}
          onPress={() => setVisible((current) => !current)}
          className={`max-w-[40%] ios:min-h-[44px] android:min-h-[48px] ios:min-w-[44px] android:min-w-[48px] flex-row items-center justify-center rounded-xl border border-field-outline focus:border-mint-600 dark:focus:border-mint-300 ios:focus:border-2 android:focus:border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-mint-300 dark:focus-visible:ring-offset-ink-900 ${
            narrowWebForm ? 'min-h-[48px] min-w-[48px] gap-[6px] px-[8px]' : 'min-h-12 min-w-12 gap-1.5 px-2.5 web:px-[8px]'
          } ${toggleSurface}`}
        >
          <View className="hidden sm:flex">
            <DecorativeIcon name={revealed ? 'eye-off-outline' : 'eye-outline'} size={17} color={colors.textMuted} />
          </View>
          <Text className={`min-w-0 shrink text-center text-sm font-semibold text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere] ${narrowWebForm ? 'leading-[1.2]' : ''}`}>
            {revealed ? 'Hide' : 'Show'}
          </Text>
        </Pressable>
      )}
    />
  );
}
