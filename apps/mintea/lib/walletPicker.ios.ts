import { tryToIsoDateInTimeZone } from '@mintea/core';
import { requireOptionalNativeModule } from 'expo';
import { normalizeWalletSelection, type WalletSelection } from './walletSelection';

type NativeWalletPicker = {
  isAvailable(): boolean;
  chooseTransactions(timeZone: string): Promise<unknown>;
  dismissPicker(): void;
};

const picker = requireOptionalNativeModule<NativeWalletPicker>('MinteaWalletPicker');

export function walletPickerAvailable(): boolean {
  try {
    return picker?.isAvailable() === true;
  } catch {
    return false;
  }
}

export async function chooseWalletTransactions(timeZone: string): Promise<WalletSelection> {
  if (!picker || !walletPickerAvailable()) return { status: 'unavailable' };
  try {
    if (!tryToIsoDateInTimeZone(new Date(), timeZone)) return { status: 'failed' };
    const response = await picker.chooseTransactions(timeZone);
    const today = tryToIsoDateInTimeZone(new Date(), timeZone);
    return today ? normalizeWalletSelection(response, today) : { status: 'failed' };
  } catch {
    return { status: 'failed' };
  }
}

export function dismissWalletPicker(): void {
  try {
    picker?.dismissPicker();
  } catch {
    // The caller has already discarded the review and any late result.
  }
}
