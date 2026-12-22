import { Platform } from 'react-native';
import { parseHoldingCents, parseHoldingMicros } from '@mintea/core';

import { decimalKeyboardAmount, decimalKeyboardUnits } from '../../lib/formKeyboard';

export function holdingInputCents(value: string) {
  return parseHoldingCents(decimalKeyboardAmount(value, Platform.OS) ?? '');
}

export function holdingInputMicros(value: string) {
  return parseHoldingMicros(decimalKeyboardUnits(value, Platform.OS) ?? '');
}
