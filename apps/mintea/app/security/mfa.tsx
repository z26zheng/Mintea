import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { SvgXml } from 'react-native-svg';
import { isAuthenticatorCode } from '@mintea/core';

import { RequireAuth } from '../../components/RequireAuth';
import { AuthButton, AuthNotice, AuthTextButton } from '../../components/auth/AuthFrame';
import { Card, Field, Loading, ModalHeader, Screen } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { createAuthenticatorSetup, discardAuthenticatorSetup } from '../../lib/authenticatorSetup';
import { DeviceLockScene } from '../../lib/deviceLock';
import { useDismiss } from '../../lib/useDismiss';

type Settings = ReturnType<typeof useAuth>['authenticatorSettings'];
type Authenticator = Awaited<ReturnType<Settings['list']>>[number];
type Enrollment = Awaited<ReturnType<Settings['enroll']>>;
type AuthenticatorSetup = ReturnType<typeof createAuthenticatorSetup>;

export default function MfaSettingsRoute() {
  const { sessionScope } = useAuth();
  const [owner, setOwner] = useState(() => ({ scope: sessionScope, revision: 0 }));
  if (owner.scope !== sessionScope) {
    setOwner({ scope: sessionScope, revision: owner.revision + 1 });
    return null;
  }
  return <MfaSettingsSession key={owner.revision} />;
}

function MfaSettingsSession() {
  const { session } = useAuth();
  const latest = useRef(session);
  const nextVisit = useRef(0);
  const [visit, setVisit] = useState<{ revision: number; setup: AuthenticatorSetup } | null>(null);
  useLayoutEffect(() => { latest.current = session; }, [session]);

  // React disconnects the covered editor's effects. Own actual navigation
  // focus outside both covers so backgrounding and token refresh keep setup.
  useFocusEffect(useCallback(() => {
    const setup = createAuthenticatorSetup(async (factorId) => {
      const owner = latest.current;
      if (owner) await discardAuthenticatorSetup(owner.user.id, owner.access_token, factorId);
    });
    setVisit({ revision: ++nextVisit.current, setup });
    return () => {
      setup.close();
      setVisit(null);
    };
  }, []));

  return (
    <DeviceLockScene sensitive>
      <RequireAuth>{visit ? <MfaSettings key={visit.revision} setup={visit.setup} /> : null}</RequireAuth>
    </DeviceLockScene>
  );
}

function MfaSettings({ setup }: { setup: AuthenticatorSetup }) {
  const { authenticatorSettings, client, isCurrentSession, recheckMfa } = useAuth();
  const dismiss = useDismiss('/(tabs)/settings');
  const focused = useRef(false);
  const latestRead = useRef(0);
  const activeRequest = useRef(false);
  const [factors, setFactors] = useState<Authenticator[] | null>(null);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [deviceName, setDeviceName] = useState('');
  const [code, setCode] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [showQr, setShowQr] = useState(true);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const read = ++latestRead.current;
    try {
      const items = await authenticatorSettings.list();
      if (focused.current && read === latestRead.current) setFactors(items);
    } catch {
      if (focused.current && read === latestRead.current) setError('Could not load your authenticators. Try again.');
    }
  }, [authenticatorSettings]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    setBusy(activeRequest.current);
    void reload();
    return () => { focused.current = false; latestRead.current++; };
  }, [reload]));

  async function run(task: () => Promise<void>) {
    if (activeRequest.current) return;
    activeRequest.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await task();
    } catch (caught) {
      if (focused.current) setError(caught instanceof Error ? caught.message : 'Could not update your authenticators.');
    } finally {
      activeRequest.current = false;
      if (focused.current) setBusy(false);
    }
  }

  const add = () => run(async () => {
    if (!deviceName.trim()) return;
    const next = await authenticatorSettings.enroll(deviceName);
    if (!setup.track(next.id)) return;
    setEnrollment(next);
    setShowQr(true);
  });

  const cancelEnrollment = () => run(async () => {
    if (!await setup.cancel()) return;
    setEnrollment(null);
    setCode('');
    setShowKey(false);
    if (focused.current) await reload();
  });

  const finishEnrollment = () => run(async () => {
    if (!isAuthenticatorCode(code)) return;
    try {
      if (!await setup.verify((id) => authenticatorSettings.verify(id, code))) return;
      setEnrollment(null);
      setCode('');
      setShowKey(false);
      setDeviceName('');
      setNotice('Authenticator added.');
      if (focused.current) await reload();
    } catch (caught) {
      setCode('');
      throw caught;
    }
  });

  const remove = (factor: Authenticator) => run(async () => {
    await authenticatorSettings.remove(factor.id);
    if (!isCurrentSession()) return;
    setRemoveId(null);
    setNotice(factor.status === 'verified' ? 'Authenticator removed.' : 'Unfinished setup discarded.');
    // GoTrue may downgrade the session that used a removed factor. Fetch
    // revised claims before the next visit to a financial screen.
    if (factor.status === 'verified') {
      const { error: refreshError } = await client.auth.refreshSession();
      if (!isCurrentSession()) return;
      recheckMfa();
      if (refreshError) throw new Error('Authenticator removed. Sign in again to refresh this device.');
    }
    if (focused.current) await reload();
  });

  const verifiedCount = factors?.filter((factor) => factor.status === 'verified').length ?? 0;

  return (
    <Screen maxWidth="3xl" standalone>
      <ModalHeader title="Authenticator app" onClose={dismiss}
        subtitle={busy ? 'You can close now. Reopen to check whether the change went through.' : undefined} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4 pb-12">
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          Require a code from your authenticator app when you sign in on a new session.
          Add a second authenticator so you can sign in if you lose the first.
        </Text>
        {error ? <AuthNotice error>{error}</AuthNotice> : null}
        {notice ? <AuthNotice>{notice}</AuthNotice> : null}

        {enrollment ? (
          <Card className="gap-4 p-4">
            <Text className="text-base font-semibold text-ink-900 dark:text-ink-100">Set up {deviceName.trim()}</Text>
            <Text className="text-sm text-ink-600 dark:text-ink-300">
              Scan the QR code in your authenticator app, or enter the setup key manually.
            </Text>
            {showQr ? (
              <View className="items-center">
                <View accessibilityLabel="Authenticator setup QR code" className="rounded-xl bg-white p-3">
                  <SvgXml xml={enrollment.totp.qr_code.replace(/^data:image\/svg\+xml;utf-8,/, '')}
                    width={192} height={192} onError={() => setShowQr(false)} />
                </View>
              </View>
            ) : null}
            <AuthTextButton label={showKey ? 'Hide setup key' : 'Show setup key'}
              onPress={() => setShowKey((current) => !current)} />
            {showKey ? (
              <Text selectable className="rounded-xl bg-ink-100 p-3 text-center font-mono text-sm text-ink-900 dark:bg-ink-800 dark:text-ink-100">
                {enrollment.totp.secret}
              </Text>
            ) : null}
            <Field label="Authenticator code" value={code}
              onChangeText={(value) => { setCode(value.replace(/\D/g, '').slice(0, 6)); setError(null); }}
              keyboardType="number-pad" autoComplete="one-time-code" maxLength={6} editable={!busy}
              onSubmitEditing={() => { void finishEnrollment(); }} />
            <AuthButton label="Verify and add authenticator" disabled={!isAuthenticatorCode(code)}
              loading={busy} onPress={() => { void finishEnrollment(); }} />
            <AuthTextButton label="Cancel setup" disabled={busy} onPress={() => { void cancelEnrollment(); }} />
          </Card>
        ) : factors === null ? (
          error ? <AuthButton label="Retry" secondary onPress={() => { setError(null); void reload(); }} />
            : <Loading label="Loading your authenticators…" />
        ) : (
          <>
            <Card className="gap-3 p-4">
              <Text className="text-base font-semibold text-ink-900 dark:text-ink-100">
                {verifiedCount ? 'Two-step verification is on' : 'Two-step verification is off'}
              </Text>
              {factors.map((factor) => (
                <View key={factor.id} className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
                  <Text className="font-semibold text-ink-900 dark:text-ink-100">
                    {factor.friendly_name || 'Authenticator'}
                  </Text>
                  <Text className="text-sm text-ink-600 dark:text-ink-300">
                    {factor.status === 'verified' ? 'Verified' : 'Setup incomplete'}
                  </Text>
                  {removeId === factor.id ? (
                    <View className="gap-2">
                      <Text className="text-sm text-ink-700 dark:text-ink-200">
                        {factor.status === 'verified' && verifiedCount === 1
                          ? 'Removing your last authenticator turns off two-step verification.'
                          : 'Remove this authenticator from your account?'}
                      </Text>
                      <AuthButton label="Confirm removal" secondary loading={busy}
                        onPress={() => { void remove(factor); }} />
                      <AuthTextButton label="Cancel removal" disabled={busy} onPress={() => setRemoveId(null)} />
                    </View>
                  ) : (
                    <AuthTextButton label={factor.status === 'verified' ? 'Remove authenticator' : 'Discard setup'}
                      disabled={busy} onPress={() => setRemoveId(factor.id)} />
                  )}
                </View>
              ))}
            </Card>
            <Card className="gap-3 p-4">
              <Field label="Authenticator name" placeholder="For example, Personal phone" value={deviceName}
                onChangeText={setDeviceName} maxLength={40} editable={!busy} />
              <AuthButton label="Add authenticator" loading={busy}
                disabled={!deviceName.trim()} onPress={() => { void add(); }} />
            </Card>
          </>
        )}
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          You can replace a lost authenticator from an already verified session.
          If you lose all verified devices and sessions, a password reset won’t restore access.
        </Text>
      </ScrollView>
    </Screen>
  );
}
