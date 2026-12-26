import { parseHoldingCents, parseHoldingMicros } from '@mintea/core';

import { decimalFormAmount, decimalFormUnits } from '../../lib/formKeyboard';

export function holdingInputCents(value: string) {
  return parseHoldingCents(decimalFormAmount(value) ?? '');
}

export function holdingInputMicros(value: string) {
  return parseHoldingMicros(decimalFormUnits(value) ?? '');
}
