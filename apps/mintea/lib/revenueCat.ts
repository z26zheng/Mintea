import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Platform } from 'react-native';
import Purchases, {
  type CustomerInfo,
  type PurchasesOfferings,
  type PurchasesPackage,
} from 'react-native-purchases';

import { useAuth } from './auth';

export const REVENUECAT_ENTITLEMENT_ID = 'premium';

export const REVENUECAT_PRODUCT_IDS = {
  monthly: 'com.mintea.app.premium.monthly',
  annual: 'com.mintea.app.premium.annual',
} as const;

export type RevenueCatPlan = keyof typeof REVENUECAT_PRODUCT_IDS;
export type RevenueCatEnvironment = 'sandbox' | 'production';

function nativeStore(): boolean {
  return Platform.OS === 'ios' || Platform.OS === 'android';
}

function configuredEnvironment(): RevenueCatEnvironment {
  const value = process.env.EXPO_PUBLIC_REVENUECAT_ENV?.trim().toLowerCase();
  return value === 'production' ? 'production' : 'sandbox';
}

function apiKeyForCurrentBuild(): string | null {
  if (!nativeStore()) return null;

  if (configuredEnvironment() === 'sandbox') {
    return process.env.EXPO_PUBLIC_REVENUECAT_TEST_API_KEY?.trim() || null;
  }

  const key =
    Platform.OS === 'ios'
      ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY
      : process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY;

  return key?.trim() || null;
}

let configuredUserId: string | null = null;
let configuration: Promise<void> | null = null;

/**
 * Configures the native SDK with the authenticated Supabase UUID.
 *
 * The API keys are public SDK keys. They identify the RevenueCat project but
 * do not authorize entitlement writes; the app still waits for the server's
 * household entitlement before showing paid data.
 */
export async function configureRevenueCat(userId: string): Promise<boolean> {
  const apiKey = apiKeyForCurrentBuild();
  if (!apiKey) return false;

  if (configuredUserId === userId) return true;

  if (!configuration) {
    configuration = (async () => {
      const alreadyConfigured = await Purchases.isConfigured();

      if (alreadyConfigured) {
        await Purchases.logIn(userId);
      } else {
        Purchases.configure({ apiKey, appUserID: userId });
      }

      configuredUserId = userId;
    })().catch((error) => {
      configuration = null;
      throw error;
    });
  }

  await configuration;

  // A logout/login can happen while the first configuration promise is
  // resolving. RevenueCat identity must follow the current Supabase user.
  if (configuredUserId !== userId) {
    await Purchases.logIn(userId);
    configuredUserId = userId;
  }

  return true;
}

export async function getRevenueCatOfferings(): Promise<PurchasesOfferings> {
  if (!nativeStore()) throw new Error('Store purchases are only available in the mobile app');
  return Purchases.getOfferings();
}

export function packageForPlan(
  offerings: PurchasesOfferings,
  plan: RevenueCatPlan,
): PurchasesPackage | null {
  const identifier = REVENUECAT_PRODUCT_IDS[plan];
  return (
    offerings.current?.availablePackages.find(
      (available) => available.product.identifier === identifier,
    ) ?? null
  );
}

/** Starts a store purchase for a package from the current RevenueCat offering. */
export async function purchaseRevenueCatPlan(
  plan: RevenueCatPlan,
): Promise<CustomerInfo> {
  const offerings = await getRevenueCatOfferings();
  const selected = packageForPlan(offerings, plan);

  if (!selected) {
    throw new Error(`RevenueCat offering is missing the ${plan} product`);
  }

  const { customerInfo } = await Purchases.purchasePackage(selected);
  return customerInfo;
}

/** Restores the store account; the authenticated server remains authoritative. */
export async function restoreRevenueCatPurchases(): Promise<CustomerInfo> {
  if (!nativeStore()) throw new Error('Store purchases are only available in the mobile app');
  return Purchases.restorePurchases();
}

export async function getRevenueCatCustomerInfo(): Promise<CustomerInfo> {
  if (!nativeStore()) throw new Error('Store purchases are only available in the mobile app');
  return Purchases.getCustomerInfo();
}

export function RevenueCatProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();

  useEffect(() => {
    if (!auth?.session?.user.id || !nativeStore() || !apiKeyForCurrentBuild()) {
      return;
    }

    void configureRevenueCat(auth.session.user.id).catch((error) => {
      // Keep authentication usable when a development build has not yet been
      // configured with a RevenueCat public key. Never print keys or receipt
      // payloads; this message is only a local setup hint.
      if (__DEV__) {
        console.warn(
          'RevenueCat could not be configured; store purchases are unavailable in this build.',
          error instanceof Error ? error.message : error,
        );
      }
    });
  }, [auth?.session?.user.id]);

  return children;
}
