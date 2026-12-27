import assert from 'node:assert/strict';
import { handler } from '../_shared/http.ts';
import {
  approvedIosRedirect,
  plaidCallbackReleaseHeaders,
  selectLinkCallback,
} from '../_shared/plaidLinkCallback.ts';

const origin = 'https://mintea-sandbox.example.com';
const callback = `${origin}/link/oauth`;
const webRedirectUri = 'http://localhost:8081/link/oauth';
const appUrl = 'https://mintea.example.com';
const iosRedirectUri = `${appUrl}/link/ios`;
const androidPackageName = 'com.mintea.app';

const sandboxWeb = {
  platform: 'web',
  environment: 'sandbox' as const,
  requestedRedirectUri: callback,
  origin,
  sandboxWebRedirectUri: callback,
  webRedirectUri,
  iosRedirectUri,
  appUrl,
  androidPackageName,
};

Deno.test('accepts and echoes the configured callback for Sandbox web on its origin', () => {
  assert.deepEqual(selectLinkCallback(sandboxWeb), {
    plaid: { redirect_uri: callback },
    acceptedRedirectUri: callback,
  });
});

Deno.test('a modern in-page request never inherits a same-origin legacy callback', () => {
  for (const environment of ['sandbox', 'production'] as const) {
    for (const phoneProfile of [false, true]) {
      assert.deepEqual(
        selectLinkCallback({
          ...sandboxWeb,
          environment,
          phoneProfile,
          webRedirectMode: 'in-page',
          requestedRedirectUri: undefined,
          webRedirectUri: callback,
        }),
        { plaid: {}, acceptedWebRedirectMode: 'in-page' },
      );
    }
  }
});

Deno.test('a modern redirect capability must agree with the platform and Sandbox callback', () => {
  const request = { ...sandboxWeb, webRedirectMode: 'sandbox-resume' };
  assert.deepEqual(selectLinkCallback(request), {
    plaid: { redirect_uri: callback },
    acceptedRedirectUri: callback,
    acceptedWebRedirectMode: 'sandbox-resume',
  });
  for (
    const change of [
      { environment: 'production' as const },
      { phoneProfile: true },
      { requestedRedirectUri: undefined },
      { webRedirectMode: 'in-page' },
      { webRedirectMode: null },
      { webRedirectMode: 'production-resume' },
      { platform: 'ios' },
      { platform: 'android' },
      { platform: undefined },
    ]
  ) {
    assert.equal(selectLinkCallback({ ...request, ...change }), null);
  }
});

Deno.test('requires the effective Sandbox environment and the explicit web platform', () => {
  assert.equal(
    selectLinkCallback({ ...sandboxWeb, environment: 'production' }),
    null,
  );
  for (const platform of ['ios', 'android', undefined, null, 'Web']) {
    assert.equal(selectLinkCallback({ ...sandboxWeb, platform }), null);
  }
});

Deno.test('a web phone profile cannot leave the tab through an explicit or legacy callback', () => {
  assert.equal(
    selectLinkCallback({ ...sandboxWeb, phoneProfile: true }),
    null,
  );
  for (const platform of ['web', undefined]) {
    assert.deepEqual(
      selectLinkCallback({
        ...sandboxWeb,
        platform,
        requestedRedirectUri: undefined,
        webRedirectUri: callback,
        phoneProfile: true,
      }),
      { plaid: {} },
    );
  }
});

Deno.test('requires the matching browser origin and dedicated callback setting', () => {
  for (
    const origin of [
      null,
      'null',
      `${sandboxWeb.origin}/`,
      'https://other.example.com',
    ]
  ) {
    assert.equal(selectLinkCallback({ ...sandboxWeb, origin }), null);
  }

  for (
    const sandboxWebRedirectUri of [
      undefined,
      '',
      'https://other.example.com/link/oauth',
    ]
  ) {
    assert.equal(
      selectLinkCallback({
        ...sandboxWeb,
        sandboxWebRedirectUri,
        webRedirectUri: callback,
      }),
      null,
    );
  }
});

Deno.test('rejects null, nonstring, and unregistered callback values', () => {
  for (
    const requestedRedirectUri of [
      null,
      false,
      1,
      {},
      [callback],
      '',
      `${callback}/`,
    ]
  ) {
    assert.equal(
      selectLinkCallback({ ...sandboxWeb, requestedRedirectUri }),
      null,
    );
  }
});

Deno.test('rejects matching configurations that are not a canonical HTTPS DNS callback', () => {
  for (
    const invalidOrigin of [
      'http://mintea-sandbox.example.com',
      'https://MINTEA-SANDBOX.example.com',
      'https://mintea-sandbox.example.com.',
      'https://mintea-sandbox.example.com:443',
      'https://mintea-sandbox.example.com:8443',
      'https://user:password@mintea-sandbox.example.com',
      'https://127.0.0.1',
      'https://[::1]',
      'https://localhost',
      'https://mintea-sandbox.example.com/',
    ]
  ) {
    const invalidCallback = `${invalidOrigin}/link/oauth`;
    assert.equal(
      selectLinkCallback({
        ...sandboxWeb,
        origin: invalidOrigin,
        requestedRedirectUri: invalidCallback,
        sandboxWebRedirectUri: invalidCallback,
      }),
      null,
      invalidCallback,
    );
  }

  for (
    const path of [
      '/link/oauth/',
      '/link/./oauth',
      '/link/%6fauth',
      '/link/oauth?',
      '/link/oauth?code=123',
      '/link/oauth#',
      '/link/oauth#fragment',
      '/another/path',
    ]
  ) {
    const invalidCallback = `${origin}${path}`;
    assert.equal(
      selectLinkCallback({
        ...sandboxWeb,
        requestedRedirectUri: invalidCallback,
        sandboxWebRedirectUri: invalidCallback,
      }),
      null,
      invalidCallback,
    );
  }
});

Deno.test('preserves legacy fallback for web and callers without a platform', () => {
  for (const platform of ['web', undefined]) {
    assert.deepEqual(
      selectLinkCallback({
        ...sandboxWeb,
        platform,
        requestedRedirectUri: undefined,
        origin: null,
      }),
      { plaid: { redirect_uri: webRedirectUri } },
    );
  }

  assert.deepEqual(
    selectLinkCallback({
      ...sandboxWeb,
      environment: 'production',
      requestedRedirectUri: undefined,
      webRedirectUri: undefined,
    }),
    { plaid: {} },
  );
});

Deno.test('keeps a legacy browser on its initiating origin and omits stale configuration', () => {
  const legacyRequest = {
    ...sandboxWeb,
    requestedRedirectUri: undefined,
    origin: 'http://localhost:8081',
  };
  assert.deepEqual(selectLinkCallback(legacyRequest), {
    plaid: { redirect_uri: webRedirectUri },
  });
  for (const platform of ['web', undefined]) {
    assert.deepEqual(
      selectLinkCallback({ ...legacyRequest, platform, origin: appUrl }),
      { plaid: {} },
    );
    assert.deepEqual(
      selectLinkCallback({ ...legacyRequest, platform, origin: 'null' }),
      { plaid: {} },
    );
  }
  for (
    const webRedirectUri of [
      'not a URL',
      'mintea://link/oauth',
      'http://account@localhost:8081/link/oauth',
      'http://localhost:8081/link/ios',
      'http://localhost:8081/other/../link/oauth',
      'http://localhost:8081/other/%2e%2e/link/oauth',
      'http://localhost:8081/link/oauth?',
      'http://localhost:8081/link/oauth#',
    ]
  ) {
    assert.deepEqual(selectLinkCallback({ ...legacyRequest, webRedirectUri }), {
      plaid: {},
    });
  }
  assert.equal(selectLinkCallback({ ...legacyRequest, platform: 'iOS' }), null);
});

Deno.test('uses only the Android package and ignores unrelated configuration', () => {
  const defaultRequest = { ...sandboxWeb, requestedRedirectUri: undefined };
  assert.deepEqual(
    selectLinkCallback({
      ...defaultRequest,
      platform: 'android',
      appUrl: 'invalid',
      iosRedirectUri: 'invalid',
      webRedirectUri: 'invalid',
    }),
    {
      plaid: { android_package_name: androidPackageName },
    },
  );
});

const iosRequest = {
  ...sandboxWeb,
  platform: 'ios',
  requestedRedirectUri: undefined,
  requestedIosRedirectUri: iosRedirectUri,
  origin: null,
};

Deno.test('uses only the dedicated iOS universal link for both item environments', () => {
  for (const environment of ['sandbox', 'production'] as const) {
    assert.deepEqual(selectLinkCallback({ ...iosRequest, environment }), {
      plaid: { redirect_uri: iosRedirectUri },
      acceptedIosRedirectUri: iosRedirectUri,
    });
  }
  for (const iosRedirectUri of ['', undefined]) {
    assert.deepEqual(
      selectLinkCallback({ ...iosRequest, iosRedirectUri, appUrl: undefined }),
      null,
    );
  }
  assert.equal(
    selectLinkCallback({ ...iosRequest, requestedRedirectUri: iosRedirectUri }),
    null,
  );
});

Deno.test('an unentitled or legacy iOS build never inherits the server callback', () => {
  for (const environment of ['sandbox', 'production'] as const) {
    for (
      const iosRedirectUri of [
        undefined,
        '',
        'invalid',
        iosRequest.iosRedirectUri,
      ]
    ) {
      const options = { ...iosRequest, environment, iosRedirectUri };
      assert.deepEqual(
        selectLinkCallback({ ...options, requestedIosRedirectUri: undefined }),
        { plaid: {} },
      );
      assert.deepEqual(
        selectLinkCallback({ ...options, requestedIosRedirectUri: null }),
        {
          plaid: {},
          acceptedIosRedirectUri: null,
        },
      );
    }
  }
});

Deno.test('a declared iOS return must match both platform and approved origin', () => {
  for (
    const requestedIosRedirectUri of [
      false,
      [],
      {},
      '',
      'null',
      appUrl,
      callback,
      iosRedirectUri + '?id=1',
      'https://other.example.com/link/ios',
    ]
  ) {
    assert.equal(
      selectLinkCallback({ ...iosRequest, requestedIosRedirectUri }),
      null,
    );
  }
  for (const platform of ['web', 'android', undefined]) {
    for (const requestedIosRedirectUri of [null, iosRedirectUri]) {
      assert.equal(
        selectLinkCallback({
          ...sandboxWeb,
          platform,
          requestedIosRedirectUri,
          requestedRedirectUri: undefined,
        }),
        null,
      );
    }
  }
});

Deno.test('the iOS return probe is public, read-only and omits invalid configuration', async () => {
  for (
    const value of [
      iosRedirectUri,
      undefined,
      'https://private.example.com/link/ios',
      iosRedirectUri + '?invalid=1',
    ]
  ) {
    let calls = 0;
    const endpoint = handler(() => {
      calls++;
      return Promise.resolve(new Response('ordinary request'));
    }, plaidCallbackReleaseHeaders({
      androidPackageName,
      iosRedirectUri: value,
      appUrl,
    }));
    const url = 'https://example.com/functions/v1/plaid-link-token';
    const response = await endpoint(new Request(url, { method: 'OPTIONS' }));
    assert.equal(calls, 0);
    assert.equal(
      response.headers.get('X-Mintea-Plaid-IOS'),
      value === iosRedirectUri ? iosRedirectUri : 'disabled',
    );
    assert.ok(response.headers.has('X-Mintea-Release'));
    assert.equal(response.headers.get('X-Mintea-Plaid-Android'), androidPackageName);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const post = await endpoint(new Request(url, { method: 'POST' }));
    assert.equal(calls, 1);
    assert.equal(post.headers.has('X-Mintea-Plaid-IOS'), false);
    assert.equal(post.headers.has('X-Mintea-Plaid-Android'), false);
  }
});

Deno.test('publishes the Android package only when Plaid will receive Mintea’s exact package', async () => {
  for (const value of [androidPackageName, '', 'com.example.preview', ' private setting\n']) {
    const headers = plaidCallbackReleaseHeaders({ androidPackageName: value });
    const endpoint = handler(() => assert.fail('Preflight must not create a Plaid token'), headers);
    const response = await endpoint(new Request('https://example.com', { method: 'OPTIONS' }));
    assert.equal(response.headers.get('X-Mintea-Plaid-Android'), value === androidPackageName ? androidPackageName : null);
    assert.equal(response.headers.get('X-Mintea-Plaid-IOS'), 'disabled');
  }
});

Deno.test('requires an explicit approved iOS app origin and exact callback path', () => {
  const canonical = 'https://mintea-ai.app';
  const canonicalRedirect = `${canonical}/link/ios`;
  assert.equal(approvedIosRedirect(canonicalRedirect, canonical), canonicalRedirect);
  assert.equal(approvedIosRedirect(canonicalRedirect), null);
  for (
    const appUrl of [
      undefined,
      '',
      'https://another.example.com',
      'https://mintea.example.com?mode=ios',
      'https://mintea.example.com/old',
      'https://mintea.example.com:443',
      'http://mintea.example.com',
      'https://127.0.0.1',
    ]
  ) {
    assert.equal(selectLinkCallback({ ...iosRequest, appUrl }), null, String(appUrl));
  }
  const legacyOrigin = 'https://mintea-seven.vercel.app';
  assert.equal(
    selectLinkCallback({
      ...iosRequest,
      appUrl: legacyOrigin,
      iosRedirectUri: `${legacyOrigin}/link/ios`,
    }),
    null,
  );
  for (
    const iosRedirectUri of [
      webRedirectUri,
      `${appUrl}/link/oauth`,
      `${appUrl}/link/ios/`,
      `${appUrl}/link/./ios`,
      `${appUrl}/else/../link/ios`,
      `${appUrl}/else/%2e%2e/link/ios`,
      `${appUrl}/link/ios?`,
      `${appUrl}/link/ios#`,
      `${appUrl}/link/ios?attempt=123`,
      `${appUrl}/link/ios#fragment`,
      'https://MINTEA.example.com/link/ios',
      'https://mintea.example.com:443/link/ios',
      'https://user@mintea.example.com/link/ios',
      'http://mintea.example.com/link/ios',
      'https://mintea.example.com.other.example.com/link/ios',
    ]
  ) {
    assert.equal(
      selectLinkCallback({ ...iosRequest, iosRedirectUri }),
      null,
      iosRedirectUri,
    );
  }
  assert.deepEqual(
    selectLinkCallback({
      ...iosRequest,
      appUrl: 'https://MINTEA.example.com/',
    }),
    {
      plaid: { redirect_uri: iosRedirectUri },
      acceptedIosRedirectUri: iosRedirectUri,
    },
  );
});
