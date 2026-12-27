export type StoreSource = 'apple' | 'google';
export type StoreCadence = 'monthly' | 'annual';
export type StorePurchaseResult = 'submitted' | 'cancelled' | 'pending';
export type StoreCurrent = () => boolean;
