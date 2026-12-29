import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const subject = '11111111-1111-4111-8111-111111111111';
const otherSubject = '22222222-2222-4222-8222-222222222222';
const current = () => true;
const publicSettings = {
  EXPO_PUBLIC_SUPABASE_URL: 'https://db.example.test',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture-public-backend-key',
  EXPO_PUBLIC_REVENUECAT_IOS_KEY: 'appl_fixture',
  EXPO_PUBLIC_REVENUECAT_ANDROID_KEY: 'goog_fixture',
};
const monthlyApple = 'com.mintea.app.connect.monthly';
const annualApple = 'com.mintea.app.connect.annual';

test('the RevenueCat dependency tarballs point to public npm for CI and EAS', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')).packages;
  const packages = ['react-native-purchases', ...Object.keys(lock)
    .filter(path => path.startsWith('node_modules/@revenuecat/'))
    .map(path => path.slice('node_modules/'.length))];
  for (const name of packages) {
    const { resolved, integrity } = lock[`node_modules/${name}`];
    assert.equal(new URL(resolved).origin, 'https://registry.npmjs.org');
    assert.match(integrity, /^sha512-[A-Za-z0-9+/]+=*$/);
  }
});

function compile(platform) {
  const text = readFileSync(new URL(`../apps/mintea/lib/connectStore${platform}.ts`, import.meta.url), 'utf8');
  return ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
}
const native = compile('.native');
const web = compile('');

function appleProduct(identifier = monthlyApple, overrides = {}) {
  return {
    identifier, price: identifier === monthlyApple ? 4.99 : 49.99,
    productCategory: 'SUBSCRIPTION', productType: 'AUTO_RENEWABLE_SUBSCRIPTION', currencyCode: 'USD',
    subscriptionPeriod: identifier === monthlyApple ? 'P1M' : 'P1Y', introPrice: null, discounts: [],
    installmentsInfo: null, ...overrides,
  };
}

function googleProduct(cadence = 'monthly', overrides = {}) {
  const period = { iso8601: cadence === 'monthly' ? 'P1M' : 'P1Y' };
  const phase = {
    billingPeriod: period, recurrenceMode: 1, offerPaymentMode: null,
    price: { currencyCode: 'USD', amountMicros: cadence === 'monthly' ? 4_990_000 : 49_990_000 },
  };
  const identifier = `mintea_connect:${cadence}`;
  const base = {
    id: cadence, productId: 'mintea_connect', storeProductId: identifier,
    isBasePlan: true, isPrepaid: false, installmentsInfo: null,
    billingPeriod: period, pricingPhases: [phase], freePhase: null, introPhase: null, ...overrides,
  };
  return {
    identifier, productCategory: 'SUBSCRIPTION', productType: 'AUTO_RENEWABLE_SUBSCRIPTION',
    defaultOption: base, subscriptionOptions: [base],
  };
}

function fixture({
  os = 'ios', expoGo = false, nativeBridge = true, env = {},
  defaultSubject = null, anonymous = false, storefront, getProducts, buy,
} = {}) {
  const calls = [];
  const exported = {};
  let appUserID = defaultSubject;
  const purchase = async (productIdentifier) => {
    if (buy) return await buy(productIdentifier);
    return {
      productIdentifier,
      get customerInfo() { assert.fail('Store response must not authorize Connect'); },
    };
  };
  const sdk = {
    isConfigured: async () => appUserID !== null,
    setLogHandler: () => {},
    configure: (config) => { calls.push(['configure', config]); appUserID = config.appUserID; },
    getAppUserID: async () => appUserID,
    isAnonymous: async () => anonymous,
    logIn: async (id) => { calls.push(['switch', id]); appUserID = id; },
    getStorefront: async () => {
      calls.push(['storefront', appUserID]);
      return storefront ? await storefront() : { countryCode: os === 'ios' ? 'USA' : 'US' };
    },
    getProducts: async (ids, category) => {
      calls.push(['products', ids, category]);
      if (getProducts) return await getProducts();
      return os === 'ios' ? [appleProduct(), appleProduct(annualApple)] : [googleProduct(), googleProduct('annual')];
    },
    purchaseStoreProduct: async (...args) => {
      calls.push(['buyApple', ...args]);
      return await purchase(args[0].identifier);
    },
    purchaseSubscriptionOption: async (...args) => {
      calls.push(['buyGoogle', ...args]);
      return await purchase(args[0].productId);
    },
    restorePurchases: async () => { calls.push(['restore', appUserID]); },
  };
  new Function('require', 'exports', 'process', native)((name) => {
    switch (name) {
      case 'expo-constants':
        return { __esModule: true, default: { executionEnvironment: expoGo ? 'storeClient' : 'standalone' },
          ExecutionEnvironment: { StoreClient: 'storeClient' } };
      case 'react-native':
        return {
          Platform: { OS: os },
          NativeModules: nativeBridge ? { RNPurchases: {} } : {},
          Linking: { openURL: async (url) => { calls.push(['open', url]); } },
        };
      case 'react-native-purchases':
        calls.push(['load']);
        return {
          __esModule: true, default: sdk, PRODUCT_CATEGORY: { SUBSCRIPTION: 'SUBSCRIPTION' },
          PRODUCT_TYPE: { AUTO_RENEWABLE_SUBSCRIPTION: 'AUTO_RENEWABLE_SUBSCRIPTION' },
          RECURRENCE_MODE: { INFINITE_RECURRING: 1 }, STOREKIT_VERSION: { STOREKIT_2: 'STOREKIT_2' },
          PURCHASES_ERROR_CODE: { PURCHASE_CANCELLED_ERROR: '1' },
        };
      default:
        assert.fail(`Unexpected module ${name}`);
    }
  }, exported, { env: { ...publicSettings, ...env } });
  return { ...exported, calls, identified: () => appUserID };
}

test('web implementation is a no-op and does not load a native runtime', async () => {
  const api = {};
  new Function('require', 'exports', web)((name) => assert.fail(`Unexpected dependency ${name}`), api);
  assert.equal(api.storeSource(), null);
  assert.equal(api.storeConfigured(), false);
  assert.equal(await api.verifyStoreOffer(subject, current), false);
  assert.equal(await api.buyStorePlan(subject, 'monthly', current), 'cancelled');
  await api.restoreStorePlan(subject, current);
  await api.manageStorePlan(current);
});

test('native installs are lazy and Expo Go, demo, absent bridge, and invalid keys never load the SDK', async () => {
  assert.deepEqual(fixture().calls, []);
  for (const options of [{ os: 'web' }, { expoGo: true }, { nativeBridge: false },
    { env: { EXPO_PUBLIC_SUPABASE_URL: '' } }, { env: { EXPO_PUBLIC_REVENUECAT_IOS_KEY: 'goog_fixture' } },
    { env: { EXPO_PUBLIC_REVENUECAT_IOS_KEY: undefined } },
    { os: 'android', env: { EXPO_PUBLIC_REVENUECAT_ANDROID_KEY: undefined } },
    { env: { EXPO_PUBLIC_REVENUECAT_IOS_KEY: 'appl_fixture\n' } },
    { os: 'android', env: { EXPO_PUBLIC_REVENUECAT_ANDROID_KEY: 'test_fixture' } }]) {
    const api = fixture(options);
    assert.equal(api.storeConfigured(), false);
    assert.equal(await api.verifyStoreOffer(subject, current), false);
    await assert.rejects(api.buyStorePlan(subject, 'monthly', current), /unavailable/);
    await assert.rejects(api.restoreStorePlan(subject, current), /unavailable/);
    assert.deepEqual(api.calls, []);
    await api.manageStorePlan(current);
    if (!api.storeSource() || options.env?.EXPO_PUBLIC_SUPABASE_URL === '') assert.deepEqual(api.calls, []);
    else assert.deepEqual(api.calls, [['open', api.storeSource() === 'apple'
      ? 'https://apps.apple.com/account/subscriptions'
      : 'https://play.google.com/store/account/subscriptions?sku=mintea_connect&package=com.mintea.app']]);
  }
  const inactive = fixture();
  for (const value of ['invalid', subject + '\n', '$RCAnonymousID:fixture']) {
    assert.equal(await inactive.verifyStoreOffer(value, current), false);
  }
  assert.equal(await inactive.verifyStoreOffer(subject, () => false), false);
  assert.equal(await inactive.buyStorePlan(subject, 'monthly', () => false), 'cancelled');
  await inactive.restoreStorePlan(subject, () => false);
  await inactive.manageStorePlan(() => false);
  assert.deepEqual(inactive.calls, []);
});

test('Apple displays and rechecks two exact subscriptions before submitting the selected product', async () => {
  const api = fixture();
  assert.equal(api.storeSource(), 'apple');
  assert.equal(api.storeConfigured(), true);
  assert.equal(await api.verifyStoreOffer(subject, current), true);
  assert.equal(await api.buyStorePlan(subject, 'annual', current), 'submitted');
  assert.equal(api.identified(), subject);
  assert.deepEqual(api.calls.filter(([name]) => name === 'configure'), [['configure', {
    apiKey: 'appl_fixture', appUserID: subject, diagnosticsEnabled: false,
    automaticDeviceIdentifierCollectionEnabled: false, shouldShowInAppMessagesAutomatically: false,
    storeKitVersion: 'STOREKIT_2',
  }]]);
  assert.deepEqual(api.calls.filter(([name]) => name === 'products'), [
    ['products', [monthlyApple, annualApple], 'SUBSCRIPTION'],
    ['products', [monthlyApple, annualApple], 'SUBSCRIPTION'],
  ]);
  assert.deepEqual(api.calls.filter(([name]) => name === 'buyApple'), [['buyApple', appleProduct(annualApple)]]);
});

test('Google selects its explicit base plan when the SDK default is a promotional offer', async () => {
  const monthly = googleProduct();
  const promotional = { ...monthly.defaultOption, id: 'monthly:trial', isBasePlan: false };
  monthly.subscriptionOptions.unshift(promotional);
  monthly.defaultOption = promotional;
  const api = fixture({ os: 'android', getProducts: () => [monthly, googleProduct('annual')] });
  assert.equal(api.storeSource(), 'google');
  assert.equal(await api.verifyStoreOffer(subject, current), true);
  assert.equal(await api.buyStorePlan(subject, 'monthly', current), 'submitted');
  assert.deepEqual(api.calls.filter(([name]) => name === 'products'), [
    ['products', ['mintea_connect'], 'SUBSCRIPTION'], ['products', ['mintea_connect'], 'SUBSCRIPTION'],
  ]);
  assert.deepEqual(api.calls.filter(([name]) => name === 'buyGoogle'), [['buyGoogle', googleProduct().defaultOption]]);
});

test('offer validation rejects other currencies, prices, cadence, terms and non-US storefronts', async () => {
  for (const change of [
    { price: 4.98 }, { currencyCode: 'CAD' }, { subscriptionPeriod: 'P3M' }, { introPrice: {} },
    { discounts: [{}] }, { installmentsInfo: {} }, { productType: 'NON_RENEWABLE_SUBSCRIPTION' },
  ]) {
    const api = fixture({ getProducts: () => [appleProduct(monthlyApple, change), appleProduct(annualApple)] });
    assert.equal(await api.verifyStoreOffer(subject, current), false);
    await assert.rejects(api.buyStorePlan(subject, 'monthly', current), /verify/);
    assert.equal(api.calls.some(([action]) => action.startsWith('buy')), false);
  }

  const playPhase = googleProduct().defaultOption.pricingPhases[0];
  for (const change of [
    { isPrepaid: true }, { isBasePlan: false }, { installmentsInfo: {} },
    { pricingPhases: [{ ...playPhase, recurrenceMode: 2 }] },
    { pricingPhases: [{ ...playPhase, price: { currencyCode: 'USD', amountMicros: 4_990_001 } }] },
    { pricingPhases: [{ ...playPhase, offerPaymentMode: 'FREE_TRIAL' }, playPhase] },
  ]) {
    const api = fixture({ os: 'android', getProducts: () => [googleProduct('monthly', change), googleProduct('annual')] });
    assert.equal(await api.verifyStoreOffer(subject, current), false);
  }
  for (const countryCode of ['CA', 'GB', undefined]) {
    const api = fixture({ storefront: () => ({ countryCode }) });
    assert.equal(await api.verifyStoreOffer(subject, current), false);
    assert.equal(api.calls.some(([action]) => action === 'products'), false);
  }
});

test('a price change between verification and purchase prevents native handoff', async () => {
  let reads = 0;
  const api = fixture({ getProducts: () => [
    appleProduct(monthlyApple, { price: ++reads === 1 ? 4.99 : 5.99 }),
    appleProduct(annualApple),
  ] });
  assert.equal(await api.verifyStoreOffer(subject, current), true);
  await assert.rejects(api.buyStorePlan(subject, 'monthly', current), /verify/);
  assert.equal(api.calls.some(([action]) => action === 'buyApple'), false);
});

test('purchase rechecks the storefront immediately before native handoff', async () => {
  let reads = 0;
  const api = fixture({ os: 'android', storefront: () => ({ countryCode: ++reads === 1 ? 'US' : 'CA' }) });
  await assert.rejects(api.buyStorePlan(subject, 'annual', current), /verify/);
  assert.equal(api.calls.filter(([action]) => action === 'storefront').length, 2);
  assert.equal(api.calls.some(([action]) => action === 'buyGoogle'), false);
});

test('an already-open native purchase holds its subject until the store returns', async () => {
  const started = Promise.withResolvers();
  const returned = Promise.withResolvers();
  const api = fixture({ buy: async () => {
    started.resolve();
    return await returned.promise;
  } });
  let firstCurrent = true;
  const buying = api.buyStorePlan(subject, 'monthly', () => firstCurrent);
  await started.promise;
  firstCurrent = false;
  const newAccount = api.verifyStoreOffer(otherSubject, current);
  await assert.rejects(api.buyStorePlan(otherSubject, 'monthly', current), /still open/);
  assert.equal(api.identified(), subject);
  assert.equal(api.calls.some(([action]) => action === 'switch'), false);
  returned.resolve({ productIdentifier: monthlyApple });
  assert.equal(await buying, 'submitted');
  assert.equal(await newAccount, true);
  assert.deepEqual(api.calls.filter(([action]) => action === 'switch'), [['switch', otherSubject]]);
  assert.equal(api.identified(), otherSubject);
});

test('stale storefront and anonymous identity never trigger a purchase or alias', async () => {
  const storefront = Promise.withResolvers();
  const started = Promise.withResolvers();
  const stale = fixture({ storefront: async () => {
    started.resolve();
    return await storefront.promise;
  } });
  let stillCurrent = true;
  const buying = stale.buyStorePlan(subject, 'monthly', () => stillCurrent);
  await started.promise;
  stillCurrent = false;
  storefront.resolve({ countryCode: 'USA' });
  assert.equal(await buying, 'cancelled');
  assert.deepEqual(stale.calls.map(([action]) => action), ['load', 'configure', 'storefront']);

  for (const options of [
    { defaultSubject: '$RCAnonymousID:fixture' },
    { defaultSubject: otherSubject, anonymous: true },
  ]) {
    const anonymous = fixture(options);
    assert.equal(await anonymous.verifyStoreOffer(subject, current), false);
    await assert.rejects(anonymous.restoreStorePlan(subject, current), /Could not restore/);
    assert.deepEqual(anonymous.calls.map(([action]) => action), ['load', 'load']);
  }
});

test('explicit cancellation and inconclusive handoff outcomes never retry or leak store errors', async () => {
  for (const [error, expected] of [
    [{ userCancelled: true }, 'cancelled'],
    [{ code: '1' }, 'cancelled'],
    [{ code: '20' }, 'pending'],
    [new Error('private provider receipt'), 'pending'],
  ]) {
    const api = fixture({ buy: () => { throw error; } });
    assert.equal(await api.buyStorePlan(subject, 'monthly', current), expected);
    assert.equal(api.calls.filter(([action]) => action === 'buyApple').length, 1);
  }
});

test('restore uses the verified subject and management opens only the fixed store destinations', async () => {
  const apple = fixture({ getProducts: () => [] });
  await apple.manageStorePlan(current);
  assert.deepEqual(apple.calls, [['open', 'https://apps.apple.com/account/subscriptions']]);
  await apple.restoreStorePlan(subject, current);
  assert.deepEqual(apple.calls.at(-1), ['restore', subject]);
  assert.equal(apple.calls.some(([action]) => action === 'products'), false);

  const google = fixture({ os: 'android' });
  await google.manageStorePlan(current);
  assert.deepEqual(google.calls, [['open', 'https://play.google.com/store/account/subscriptions?sku=mintea_connect&package=com.mintea.app']]);
});
