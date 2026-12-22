// React Native Web calls dismissKeyboard on every scroll in on-drag mode,
// including when the browser is bringing a focused input back into view.
export function formKeyboardDismissMode(platform: string) {
  return platform === 'ios' ? 'interactive' : platform === 'android' ? 'on-drag' : 'none';
}

type SubmitBehavior = 'submit' | 'blurAndSubmit' | 'newline';

// Web still schedules a blur after onSubmitEditing unless blurOnSubmit is
// explicitly false. Let the validation handler control which field gets focus.
export function formSubmitProps(platform: string, behavior?: SubmitBehavior) {
  if (behavior === undefined) return {};
  if (platform !== 'web') return { submitBehavior: behavior };
  return { blurOnSubmit: behavior === 'blurAndSubmit' };
}

// Hermes on iOS may omit formatToParts. A single digit before the decimal
// point avoids grouping and gives us the separator the native locale uses.
function usesDecimalComma(locale?: string) {
  return new Intl.NumberFormat(locale).format(1.1).includes(',');
}

/** Normalize amounts entered with a localized decimal keyboard. */
export function decimalFormAmount(value: string, locale?: string): string | null {
  if (!value.includes(',')) return value;
  const trimmed = value.trim();
  if (/^-?\$?\d*,\d{0,2}$/.test(trimmed)) return trimmed.replace(',', '.');
  // In a comma-decimal locale, "1,234" has too many places for money.
  // Never turn that into a much larger amount, even when parts are unavailable.
  return usesDecimalComma(locale) ? null : value;
}

/** Keep the existing web syntax in forms that only localize native keyboard input. */
export function decimalKeyboardAmount(value: string, platform: string, locale?: string): string | null {
  return platform === 'web' ? value : decimalFormAmount(value, locale);
}

/** Fractional units and per-unit prices support up to six places. */
export function decimalKeyboardUnits(value: string, platform: string, locale?: string): string | null {
  if (platform === 'web' || !value.includes(',')) return value;
  const trimmed = value.trim();
  const commaLocale = usesDecimalComma(locale);
  if (/^\d*,\d{0,6}$/.test(trimmed)) {
    if (!commaLocale && /^[1-9]\d{0,2},\d{3}$/.test(trimmed)) return value;
    return trimmed.replace(',', '.');
  }
  return commaLocale ? null : value;
}
