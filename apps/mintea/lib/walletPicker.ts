import type { WalletSelection } from './walletSelection';

export function walletPickerAvailable(): boolean {
  return false;
}

export async function chooseWalletTransactions(_timeZone: string): Promise<WalletSelection> {
  return { status: 'unavailable' };
}

export function dismissWalletPicker(): void {}
