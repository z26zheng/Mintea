import type { StoreCadence, StoreCurrent, StorePurchaseResult, StoreSource } from './connectStoreTypes';

export type { StoreCadence, StoreCurrent, StorePurchaseResult, StoreSource } from './connectStoreTypes';

export function storeSource(): StoreSource | null {
  return null;
}

export function storeConfigured(): boolean {
  return false;
}

export async function verifyStoreOffer(_subject: string, _current: StoreCurrent): Promise<boolean> {
  return false;
}

export async function buyStorePlan(_subject: string, _cadence: StoreCadence, _current: StoreCurrent): Promise<StorePurchaseResult> {
  return 'cancelled';
}

export async function restoreStorePlan(_subject: string, _current: StoreCurrent): Promise<void> {}

export async function manageStorePlan(_current: StoreCurrent): Promise<void> {}
