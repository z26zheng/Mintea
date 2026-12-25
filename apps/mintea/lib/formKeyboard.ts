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

const easternArabicDecimal = /[٠-٩۰-۹٫]/;

function normalizeEasternArabicDecimal(value: string): string | null {
  const amount = value.trim()
    // Intl can prefix a localized sign with a direction mark.
    .replace(/^[\u061c\u200e\u200f](?=[+−-])/, '')
    .replace(/^−/, '-')
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace('٫', '.');
  // Arabic grouping and mixed separators need review. Pass only ungrouped
  // digits to the existing amount or quantity validator.
  return /^[+-]?\d*(?:\.\d*)?$/.test(amount) ? amount : null;
}

/** Normalize amounts entered with a localized decimal keyboard. */
export function decimalFormAmount(value: string, locale?: string): string | null {
  if (easternArabicDecimal.test(value)) return normalizeEasternArabicDecimal(value);
  if (!value.includes(',')) return value;
  const trimmed = value.trim();
  if (/^-?\$?\d*,\d{0,2}$/.test(trimmed)) return trimmed.replace(',', '.');
  // A leading zero cannot introduce a thousands group. Reject 0,005
  // rather than having the downstream parser treat it as five whole units.
  if (/^[+($\s-]*0\d*,/.test(trimmed)) return null;
  // In a comma-decimal locale, "1,234" has too many places for money.
  // Never turn that into a much larger amount, even when parts are unavailable.
  return usesDecimalComma(locale) ? null : value;
}

/** Fractional units and per-unit prices support up to six places. */
export function decimalFormUnits(value: string, locale?: string): string | null {
  if (easternArabicDecimal.test(value)) return normalizeEasternArabicDecimal(value);
  if (!value.includes(',')) return value;
  const trimmed = value.trim();
  const commaLocale = usesDecimalComma(locale);
  if (/^\d*,\d{0,6}$/.test(trimmed)) {
    if (!commaLocale && /^[1-9]\d{0,2},\d{3}$/.test(trimmed)) return value;
    return trimmed.replace(',', '.');
  }
  return commaLocale ? null : value;
}
