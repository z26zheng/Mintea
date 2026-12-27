import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Linking, NativeModules, Platform } from 'react-native';
import type { PurchasesStoreProduct, SubscriptionOption } from 'react-native-purchases';
import type { StoreCadence, StoreCurrent, StorePurchaseResult, StoreSource } from './connectStoreTypes';

export type { StoreCadence, StoreCurrent, StorePurchaseResult, StoreSource } from './connectStoreTypes';

type StoreSdk = typeof import('react-native-purchases');
type StoreConfig = { source: StoreSource; key: string };
type StoreOffer =
  | { source: 'apple'; product: PurchasesStoreProduct }
  | { source: 'google'; option: SubscriptionOption };

// The billing service creates subjects with PostgreSQL's gen_random_uuid().
const subjectId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const googleSubscription = 'mintea_connect';
const plans = {
  monthly: { apple: 'com.mintea.app.connect.monthly', period: 'P1M', price: 4.99, micros: 4_990_000 },
  annual: { apple: 'com.mintea.app.connect.annual', period: 'P1Y', price: 49.99, micros: 49_990_000 },
} as const;
const managementUrl = {
  apple: 'https://apps.apple.com/account/subscriptions',
  google: 'https://play.google.com/store/account/subscriptions?sku=mintea_connect&package=com.mintea.app',
} as const;

function isSubjectId(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && subjectId.test(value);
}

export function storeSource(): StoreSource | null {
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return null;
  if (Platform.OS === 'ios') return 'apple';
  if (Platform.OS === 'android') return 'google';
  return null;
}

function storeConfig(): StoreConfig | null {
  const source = storeSource();
  if (!source || !process.env.EXPO_PUBLIC_SUPABASE_URL || !process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY) return null;
  const key = source === 'apple' ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY : process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY;
  const pattern = source === 'apple' ? /^appl_[A-Za-z0-9_-]+$/ : /^goog_[A-Za-z0-9_-]+$/;
  if (!key || key.trim() !== key || !pattern.test(key) || !NativeModules.RNPurchases) return null;
  return { source, key };
}

export function storeConfigured(): boolean {
  return storeConfig() !== null;
}

// Keep the SDK on the same subject for the entire native store operation.
let storeQueue = Promise.resolve();
let interactiveOperation = false;

function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const next = storeQueue.then(operation);
  storeQueue = next.then(() => {}, () => {});
  return next;
}

async function interactive<T>(operation: () => Promise<T>): Promise<T> {
  if (interactiveOperation) throw new Error('Another store action is still open.');
  interactiveOperation = true;
  try {
    return await serialized(operation);
  } finally {
    interactiveOperation = false;
  }
}

async function identifiedSubject(sdk: StoreSdk, current: StoreCurrent): Promise<string | null> {
  if (!current()) return null;
  const id = await sdk.default.getAppUserID();
  if (!current() || !isSubjectId(id) || await sdk.default.isAnonymous()) return null;
  return current() ? id : null;
}

async function openStore(config: StoreConfig, subject: string, current: StoreCurrent): Promise<StoreSdk | null> {
  if (!current() || !isSubjectId(subject)) return null;
  const sdk = await import('react-native-purchases');
  if (!current()) return null;
  const purchases = sdk.default;
  const configured = await purchases.isConfigured();
  if (!current()) return null;
  purchases.setLogHandler(() => {});
  if (!configured) {
    purchases.configure({
      apiKey: config.key,
      appUserID: subject,
      diagnosticsEnabled: false,
      automaticDeviceIdentifierCollectionEnabled: false,
      shouldShowInAppMessagesAutomatically: false,
      ...(config.source === 'apple' ? { storeKitVersion: sdk.STOREKIT_VERSION.STOREKIT_2 } : {}),
    });
  }
  const previous = await identifiedSubject(sdk, current);
  if (!previous || !current()) return null;
  if (previous === subject) return sdk;
  // Both sides are identified. Logging out would create an anonymous identity.
  await purchases.logIn(subject);
  return await identifiedSubject(sdk, current) === subject ? sdk : null;
}

function appleOffer(sdk: StoreSdk, product: PurchasesStoreProduct, cadence: StoreCadence): StoreOffer | null {
  const plan = plans[cadence];
  if (product.productType !== sdk.PRODUCT_TYPE.AUTO_RENEWABLE_SUBSCRIPTION ||
    product.subscriptionPeriod !== plan.period || product.currencyCode !== 'USD' ||
    product.price !== plan.price || product.introPrice !== null ||
    (product.discounts !== null && product.discounts.length !== 0) ||
    product.installmentsInfo !== null) return null;
  return { source: 'apple', product };
}

function googleOffer(sdk: StoreSdk, product: PurchasesStoreProduct, cadence: StoreCadence): StoreOffer | null {
  const plan = plans[cadence];
  const basePlans = product.subscriptionOptions?.filter((option) =>
    option.isBasePlan && option.id === cadence && option.productId === googleSubscription &&
    option.storeProductId === product.identifier);
  if (basePlans?.length !== 1) return null;
  const option = basePlans[0];
  const [phase] = option.pricingPhases;
  if (option.isPrepaid !== false || option.installmentsInfo !== null ||
    option.freePhase !== null || option.introPhase !== null ||
    option.billingPeriod?.iso8601 !== plan.period || option.pricingPhases.length !== 1 ||
    phase.billingPeriod.iso8601 !== plan.period || phase.recurrenceMode !== sdk.RECURRENCE_MODE.INFINITE_RECURRING ||
    phase.offerPaymentMode !== null || phase.price.currencyCode !== 'USD' ||
    phase.price.amountMicros !== plan.micros) return null;
  return { source: 'google', option };
}

function selectOffer(sdk: StoreSdk, source: StoreSource, products: PurchasesStoreProduct[], cadence: StoreCadence) {
  const identifier = source === 'apple' ? plans[cadence].apple : `${googleSubscription}:${cadence}`;
  const matched = products.filter((product) => product.identifier === identifier);
  if (matched.length !== 1 || matched[0].productCategory !== sdk.PRODUCT_CATEGORY.SUBSCRIPTION) return null;
  return source === 'apple'
    ? appleOffer(sdk, matched[0], cadence)
    : googleOffer(sdk, matched[0], cadence);
}

function isUsStorefront(country: string | undefined) {
  return country === 'US' || country === 'USA';
}

async function readOffers(sdk: StoreSdk, source: StoreSource, current: StoreCurrent) {
  if (!current() || !isUsStorefront((await sdk.default.getStorefront())?.countryCode) || !current()) return null;
  const productIds = source === 'apple' ? [plans.monthly.apple, plans.annual.apple] : [googleSubscription];
  const products = await sdk.default.getProducts(productIds, sdk.PRODUCT_CATEGORY.SUBSCRIPTION);
  if (!current()) return null;
  const monthly = selectOffer(sdk, source, products, 'monthly');
  const annual = selectOffer(sdk, source, products, 'annual');
  return monthly && annual ? { monthly, annual } : null;
}

export async function verifyStoreOffer(subject: string, current: StoreCurrent): Promise<boolean> {
  if (!current() || !isSubjectId(subject)) return false;
  const config = storeConfig();
  if (!config) return false;
  try {
    return await serialized(async () => {
      const sdk = await openStore(config, subject, current);
      const offers = sdk && await readOffers(sdk, config.source, current);
      return Boolean(sdk && offers && await identifiedSubject(sdk, current) === subject && current());
    });
  } catch {
    return false;
  }
}

export async function buyStorePlan(subject: string, cadence: StoreCadence, current: StoreCurrent): Promise<StorePurchaseResult> {
  if (!current()) return 'cancelled';
  const config = storeConfig();
  if (!config || !isSubjectId(subject) || (cadence !== 'monthly' && cadence !== 'annual')) {
    throw new Error('Connect purchases are unavailable in this store.');
  }
  return interactive(async () => {
    let sdk: StoreSdk | null;
    let offer: StoreOffer | null;
    try {
      sdk = await openStore(config, subject, current);
      const offers = sdk && await readOffers(sdk, config.source, current);
      offer = offers?.[cadence] ?? null;
      if (!current()) return 'cancelled';
      if (!sdk || !offer || await identifiedSubject(sdk, current) !== subject ||
        !current() || !isUsStorefront((await sdk.default.getStorefront())?.countryCode)) {
        throw new Error('Offer unavailable');
      }
    } catch {
      if (!current()) return 'cancelled';
      throw new Error('Could not verify the current Connect store offer.');
    }
    if (!current()) return 'cancelled';
    try {
      if (offer.source === 'apple') {
        const result = await sdk.default.purchaseStoreProduct(offer.product);
        return result.productIdentifier === offer.product.identifier ? 'submitted' : 'pending';
      }
      const result = await sdk.default.purchaseSubscriptionOption(offer.option);
      return result.productIdentifier === offer.option.productId ||
        result.productIdentifier === offer.option.storeProductId ? 'submitted' : 'pending';
    } catch (error) {
      if (error && typeof error === 'object' &&
        (('userCancelled' in error && error.userCancelled === true) ||
          ('code' in error && error.code === sdk.PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR))) return 'cancelled';
      // The storefront may have accepted payment despite a missing reply.
      return 'pending';
    }
  });
}

export async function restoreStorePlan(subject: string, current: StoreCurrent): Promise<void> {
  if (!current()) return;
  const config = storeConfig();
  if (!config || !isSubjectId(subject)) throw new Error('Store restore is unavailable.');
  return interactive(async () => {
    try {
      const sdk = await openStore(config, subject, current);
      if (!current()) return;
      if (!sdk) throw new Error('Store subject unavailable');
      await sdk.default.restorePurchases();
    } catch {
      throw new Error('Could not restore Connect from the store.');
    }
  });
}

export async function manageStorePlan(current: StoreCurrent): Promise<void> {
  if (!current()) return;
  // A payer can always open their store's subscription manager even if
  // new SDK operations have been disabled for this build.
  const source = storeSource();
  if (!source || !process.env.EXPO_PUBLIC_SUPABASE_URL || !process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY) return;
  try {
    await Linking.openURL(managementUrl[source]);
  } catch {
    throw new Error('Could not open your store subscriptions.');
  }
}
