import { familyInvitationsOpen } from '../../lib/familyLaunchScope';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, BackHandler, Platform, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Redirect, useFocusEffect, useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';

import { AuthActionError, useAuth } from '../../lib/auth';
import { PendingVerification } from '../../components/auth/VerificationExit';
import type { SocialProvider } from '../../lib/nativeAuth';
import { homeShortcutInbox, homeShortcutSignInTitle } from '../../lib/homeShortcuts';
import { SignupEligibility, type SignupCheck } from '../../components/auth/SignupEligibility';
import { readRegistrationAvailability } from '../../lib/registrationAvailability';
import { useUnobscuredWindowHeight } from '../../lib/useUnobscuredWindowHeight';
import { clearWebSignInRecovery } from '../../lib/webSignInRecovery';
import {
  MIN_PASSWORD_LENGTH,
  FAMILY_SWITCH_RESUME, familyInviteDestination, familySwitchDestination,
  accountDeletionReviewPath,
  familyInviteFromFragment,
  googlePasswordSetupLabel,
  normalizeAuthMode,
  normalizeInviteToken,
  normalizeSignInStatus,
  passwordResetPrefill,
  signInDestinationHint,
  signInStatusCopy,
  validateAuthEmail,
  validateAuthPassword,
  type AuthMode,
} from '../../lib/authFlow';
import { AuthButton, AuthDivider, AuthFrame, AuthNotice, AuthResourceLinks, AuthTextButton, authKeyboardSubmit,
  dismissNativeAuthKeyboard, narrowAuthField } from '../../components/auth/AuthFrame';
import { useClearOnLeave } from '../../components/auth/useClearOnLeave';
import { AuthPasswordField } from '../../components/auth/AuthPasswordField';
import { FinishSignIn } from '../../components/auth/FinishSignIn';
import { RequestConfirmationLink } from '../../components/auth/RequestConfirmationLink';
import { useEmailCooldown } from '../../components/auth/useEmailCooldown';
import { Field, Loading } from '../../components/ui';

type Action = 'password' | SocialProvider | 'resend';
const unknownRegistration = { available: null as boolean | null, checked: false, checking: false, recheck: null as 'paused' | 'unknown' | null };
const stillPaused = 'New signups are still paused.';
const signupUnverified = 'Couldn’t confirm that signup has reopened. Try again.';

export default function SignIn() {
  const {
    session, sessionScope, isLoading, isRecoveringPassword, mfaStatus, signIn, signUp,
    resendConfirmation, providers, signInWithProvider, authReturn, linkError, clearLinkError,
    resumedInvite, resumeInvite, familySwitch, authTask, setPasswordResetDraft, cancelWebSignIn,
  } = useAuth();
  const router = useRouter();
  const focused = useIsFocused();
  const { width, height } = useWindowDimensions();
  const layoutHeight = useUnobscuredWindowHeight(width, height);
  const params = useLocalSearchParams<{
    mode?: string | string[];
    status?: string | string[];
    task?: string | string[];
    invite?: string | string[];
    '#'?: string;
    resume?: string;
  }>();
  const reviewFamily = familyInvitationsOpen && params.resume === FAMILY_SWITCH_RESUME;
  const nativeOAuthInvite = Platform.OS !== 'web' && authReturn?.flow === 'oauth' && authReturn.outcome === 'success' && authReturn.invite;
  const reviewFromMemory = reviewFamily && !nativeOAuthInvite;
  const heldInvitation = !familyInvitationsOpen && (params.invite !== undefined ||
    params.resume === 'family' || params.resume === FAMILY_SWITCH_RESUME || !!familyInviteFromFragment(params['#']));
  const invite = !familyInvitationsOpen ? null : familyInviteFromFragment(params['#']) ?? normalizeInviteToken(params.invite) ??
    (reviewFamily ? familySwitch?.token : null) ??
    (params.resume === 'family' ? resumedInvite ?? authReturn?.invite : null) ??
    (authReturn?.flow === 'oauth' && authReturn.outcome === 'success' ? authReturn.invite : null);
  const mode = normalizeAuthMode(params.mode);
  const pendingShortcut = useSyncExternalStore(homeShortcutInbox.subscribe, homeShortcutInbox.getSnapshot, () => null);
  const shortcut = Platform.OS !== 'web' && pendingShortcut && !pendingShortcut.userId && !invite && !reviewFamily ? pendingShortcut : null;
  const isSignUp = mode === 'sign-up';
  const statusKey = normalizeSignInStatus(params.status) ?? (reviewFamily ? 'switch-account' : null);
  const pastedWebInvite = Platform.OS === 'web' && reviewFamily && (familySwitch?.pasted ?? !invite);
  const externalInvite = pastedWebInvite ? null : invite;
  const iosStatus = Platform.OS === 'ios' && !isSignUp ? statusKey : null;
  const signedIn = Boolean(session);
  const status = isSignUp ? null : signInStatusCopy(statusKey, {
    googleAvailable: providers.includes('google'),
    appleAvailable: providers.includes('apple'),
    scope: Platform.OS === 'web' ? 'browser' : 'device',
  });
  const emailInput = useRef<TextInput>(null);
  const passwordInput = useRef<TextInput>(null);
  const focusAfterPasswordCancel = useRef(false);
  const googleButton = useRef<View>(null);
  const focusAfterGoogleCancel = useRef(false);
  const activeAction = useRef<{ kind: Action; cancellation: AbortController } | null>(null);
  const previousScope = useRef(sessionScope);
  const webPasswordForm = useRef({});
  const cancelWebSignInRef = useRef(cancelWebSignIn);
  cancelWebSignInRef.current = cancelWebSignIn;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [emailTouched, setEmailTouched] = useState(false);
  const [passwordTouched, setPasswordTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(status?.notice ?? null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [confirmation, setConfirmation] = useState<{ email: string; requested: boolean } | null>(null);
  const [requestingConfirmation, setRequestingConfirmation] = useState(false);
  const [registration, setRegistration] = useState(unknownRegistration);
  const [admission, setAdmission] = useState<SignupCheck | null>(null);
  const [registrationRestore, setRegistrationRestore] = useState(0);
  const registrationRequest = useRef<AbortController | null>(null);
  const cooldown = useEmailCooldown();
  const clearCooldown = cooldown.clear;

  const clearPassword = useCallback(() => {
    focusAfterPasswordCancel.current = false;
    setPassword('');
    setPasswordTouched(false);
  }, []);

  const cancelRegistrationCheck = useCallback(() => {
    registrationRequest.current?.abort();
    registrationRequest.current = null;
  }, []);

  const checkRegistration = useCallback(async (rechecked = false) => {
    cancelRegistrationCheck();
    const controller = new AbortController();
    registrationRequest.current = controller;
    setRegistration((previous) => ({ ...previous, checking: true }));
    const available = await readRegistrationAvailability(controller);
    if (registrationRequest.current !== controller) return null;
    registrationRequest.current = null;
    const recheck = !rechecked || available === true ? null : available === false ? 'paused' : 'unknown';
    setRegistration({ available, checked: true, checking: false, recheck });
    if (Platform.OS === 'ios' && recheck) {
      AccessibilityInfo.announceForAccessibilityWithOptions(recheck === 'paused' ? stillPaused : signupUnverified, { queue: true });
    }
    return available;
  }, [cancelRegistrationCheck]);

  const canCheckRegistration = !heldInvitation && focused && isSignUp && !signedIn && !isLoading && mfaStatus !== 'checking' &&
    !isRecoveringPassword && !confirmation && !requestingConfirmation;
  const openingSignup = isSignUp && !registration.checked;
  const showPausedRegistration = isSignUp && registration.available !== true;
  useEffect(() => {
    setRegistration(unknownRegistration);
    setAdmission(null);
    if (!canCheckRegistration) return;
    void checkRegistration();
    return cancelRegistrationCheck;
  }, [canCheckRegistration, cancelRegistrationCheck, checkRegistration, registrationRestore, sessionScope]);
  useEffect(() => {
    if (showPausedRegistration) {
      clearPassword();
      setAdmission(null);
    }
  }, [clearPassword, showPausedRegistration]);
  useEffect(() => {
    if (!admission || busy) return;
    const timer = setTimeout(() => {
      setAdmission(null);
      clearPassword();
      setError('Your signup check expired. Review your eligibility again.');
    }, Math.max(0, admission.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [admission, busy, clearPassword]);

  const finish = useCallback((action: NonNullable<typeof activeAction.current>) => {
    if (activeAction.current !== action) return;
    activeAction.current = null;
    setBusy(null);
  }, []);

  const abortActiveAction = useCallback(() => {
    const action = activeAction.current;
    if (!action) return;
    finish(action);
    action.cancellation.abort();
  }, [finish]);

  const openForm = useCallback((nextMode: AuthMode) => {
    if (activeAction.current && activeAction.current.kind !== 'resend') return;
    abortActiveAction();
    setAdmission(null);
    if (nextMode !== mode) router.setParams({ mode: nextMode, status: undefined });
    setConfirmation(null);
    clearCooldown();
    clearPassword();
    setEmailTouched(false);
    setError(null);
    setNotice(null);
    clearLinkError();
  }, [abortActiveAction, clearCooldown, clearLinkError, clearPassword, mode, router]);

  useClearOnLeave(() => {
    clearPassword();
    cancelRegistrationCheck();
    setRegistration(unknownRegistration);
    setAdmission(null);
    focusAfterGoogleCancel.current = false;
    const action = activeAction.current;
    if (Platform.OS === 'web' && action?.kind === 'google') {
      // Page hide also occurs when Google opens. Stop pending work, but keep
      // a published return until route blur or a restored sign-in page cancels it.
      action.cancellation.abort();
    } else {
      abortActiveAction();
    }
  });

  const cancelGoogle = useCallback(() => {
    if (activeAction.current?.kind !== 'google') return;
    abortActiveAction();
    cancelWebSignInRef.current();
  }, [abortActiveAction]);
  useFocusEffect(useCallback(() => {
    if (Platform.OS === 'web') return cancelGoogle;
  }, [cancelGoogle]));

  const confirmationOpen = confirmation !== null;
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      focusAfterPasswordCancel.current = false;
      if (!confirmationOpen) return false;
      openForm(mode);
      return true;
    });
    return () => back.remove();
  }, [confirmationOpen, mode, openForm]));

  const taskEntry = params.task;
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'web' || typeof taskEntry !== 'string') return;
    return () => {
      // Expo updates the browser address after the screen loses focus. A
      // reload keeps the same entry, while Back or a new route retires it.
      requestAnimationFrame(() => authTask.leaveWebSignIn(taskEntry, window.location));
    };
  }, [authTask, taskEntry]));

  useLayoutEffect(() => {
    webPasswordForm.current = {};
    focusAfterGoogleCancel.current = false;
    if (previousScope.current !== sessionScope || signedIn || statusKey) setEmail('');
    previousScope.current = sessionScope;
    // A successful password sign-in can publish its session before it finishes
    // claiming a web destination. Keep that action until it settles.
    if (!signedIn) {
      activeAction.current?.cancellation.abort();
      activeAction.current = null;
      setBusy(null);
      clearCooldown();
    }
    clearPassword();
    setConfirmation(null);
    setRequestingConfirmation(false);
    setEmailTouched(false);
    setError(null);
    setProviderError(null);
    setNotice(status?.notice ?? null);
  }, [clearCooldown, clearPassword, mode, sessionScope, signedIn, status?.notice, statusKey]);

  useLayoutEffect(() => {
    if (busy || !focusAfterPasswordCancel.current) return;
    const focusPassword = () => {
      if (!focusAfterPasswordCancel.current || activeAction.current) return;
      focusAfterPasswordCancel.current = false;
      passwordInput.current?.focus();
    };
    if (Platform.OS !== 'android') return focusPassword();
    // Removing the focused Cancel button can send Android focus to Home
    // even after the keyboard opens. Let that layout finish before asking
    // for the secure field, and honor any new action in the meantime.
    let focusFrame: number | undefined;
    const layoutFrame = requestAnimationFrame(() => {
      if (focusAfterPasswordCancel.current) focusFrame = requestAnimationFrame(focusPassword);
    });
    return () => {
      cancelAnimationFrame(layoutFrame);
      if (focusFrame !== undefined) cancelAnimationFrame(focusFrame);
    };
  }, [busy]);

  useLayoutEffect(() => {
    if (busy || !focusAfterGoogleCancel.current) return;
    focusAfterGoogleCancel.current = false;
    googleButton.current?.focus();
  }, [busy]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    clearWebSignInRecovery();
    // The browser can restore this page with its React state intact if the
    // user navigates back from the Google account picker.
    const restore = (event: PageTransitionEvent) => {
      cancelGoogle();
      // A back-forward cache restore can preserve focus while the previous
      // availability request was canceled on pagehide.
      if (event.persisted) setRegistrationRestore((previous) => previous + 1);
    };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, [cancelGoogle]);

  const nativeProvider = Platform.OS !== 'web' && !session && (busy === 'google' || busy === 'apple')
    ? activeAction.current : null;

  function cancelNativeProvider() {
    if (!nativeProvider || activeAction.current !== nativeProvider) return false;
    abortActiveAction();
    return true;
  }

  if (isLoading && nativeProvider) {
    return (
      <AuthFrame title="Finishing sign-in" layoutHeight={layoutHeight}>
        <Loading label="Opening Mintea…" />
        <AuthButton label="Cancel sign-in" secondary onPress={() => {
          if (!cancelNativeProvider()) return;
          authTask.abandon();
          if (shortcut) homeShortcutInbox.abandon(shortcut.id);
          router.dismissTo('/');
        }} />
      </AuthFrame>
    );
  }
  if (isLoading) return <Loading label="Opening Mintea…" />;
  if (mfaStatus === 'checking') return <PendingVerification label="Opening Mintea…" invite={invite} reviewFamily={reviewFromMemory} />;
  // Wait for the local password response to claim a task before the SDK's
  // earlier session notification can send this form to its destination.
  if (Platform.OS === 'web' && typeof taskEntry === 'string' && !isSignUp && session && busy === 'password') {
    return <Loading label="Opening Mintea…" />;
  }
  if (session && mfaStatus !== 'ready') {
    // Native provider returns already hold their invitation in AuthProvider.
    const routeInvite = Platform.OS !== 'web' && authReturn?.flow === 'oauth' && authReturn.invite === invite ? null : invite;
    return <Redirect href={reviewFromMemory ? familySwitchDestination('/(auth)/verify-mfa')
      : familyInviteDestination('/(auth)/verify-mfa', routeInvite, Platform.OS === 'web')} />;
  }
  if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;
  if (heldInvitation) return <Redirect href="/family/accept" />;
  if (session) return <FinishSignIn invite={invite} reviewFamily={reviewFromMemory} />;

  const emailError = emailTouched ? validateAuthEmail(email) : undefined;
  const passwordError = passwordTouched ? validateAuthPassword(password, isSignUp) : undefined;
  const failedNativeOAuth = Platform.OS !== 'web' && authReturn?.flow === 'oauth' && authReturn.outcome === 'failed' &&
    !authReturn.invite && !resumedInvite && !familySwitch && params.resume !== 'family';
  const passwordSetupLabel = googlePasswordSetupLabel(Platform.OS);
  const linkNotice = linkError && failedNativeOAuth && providers.length === 0
    ? 'Provider sign-in didn’t finish. Sign in with the email address on your existing Mintea account. If you need a password, choose “Forgot your password?” to get a reset link.'
    : linkError;
  const canLeaveFailedOAuth = failedNativeOAuth && (authReturn.retryAccountSwitch
    ? statusKey === 'switch-account'
    : (!statusKey || statusKey === 'signed-out') && !params.resume && !params.invite && !params['#']);
  const nativeHome = !invite && !reviewFamily && (!linkError || shortcut || canLeaveFailedOAuth) ? {
    disabled: Boolean(busy),
    onPress: () => {
      if (canLeaveFailedOAuth && linkError) clearLinkError();
      // Welcome would reopen sign-in for a pending destination.
      authTask.abandon();
      if (shortcut) homeShortcutInbox.abandon(shortcut.id);
    },
  } : undefined;

  function start(kind: Action) {
    if (activeAction.current) return null;
    focusAfterPasswordCancel.current = false;
    focusAfterGoogleCancel.current = false;
    const action = { kind, cancellation: new AbortController() };
    activeAction.current = action;
    setBusy(kind);
    setError(null);
    setProviderError(null);
    setNotice(null);
    clearLinkError();
    return action;
  }

  function cancelPasswordSignIn() {
    const action = activeAction.current;
    if (action?.kind !== 'password') return;
    abortActiveAction();
    if (isSignUp) {
      cancelRegistrationCheck();
      setAdmission(null);
    }
    clearPassword();
    focusAfterPasswordCancel.current = !isSignUp && (Platform.OS === 'web' || Platform.OS === 'android');
    setNotice(isSignUp ? 'Stopped waiting for account setup. If a confirmation email arrives, open it to continue.' : 'Sign-in canceled.');
  }

  function openPasswordHelp(setup = false) {
    if (activeAction.current) return;
    let preferencesEntry: string | null = null;
    if (Platform.OS === 'web') {
      const destination = authTask.peek();
      const direct = !externalInvite && !reviewFamily && !statusKey;
      const resumeReview = direct &&
        (destination === accountDeletionReviewPath || (typeof destination === 'object' && destination?.kind === 'email-family'));
      if (direct && typeof taskEntry === 'string' && typeof destination === 'object' && destination?.kind === 'alert-preferences') {
        preferencesEntry = cancelWebSignIn(taskEntry);
      } else cancelWebSignIn();
      // Recovery carries the canonical review under its own email attempt.
      if (resumeReview) authTask.restore(destination, null, authTask.getEpoch());
    }
    dismissNativeAuthKeyboard();
    clearPassword();
    resumeInvite(externalInvite);
    setPasswordResetDraft(passwordResetPrefill(email));
    const resume = reviewFamily ? FAMILY_SWITCH_RESUME : externalInvite ? 'family' : null;
    router.push({
      pathname: '/(auth)/forgot-password',
      ...(resume || setup || statusKey || preferencesEntry ? { params: {
        ...(resume ? { resume } : {}),
        ...(setup ? { setup: 'google' } : {}),
        ...(statusKey ? { status: statusKey } : {}),
        ...(preferencesEntry ? { task: preferencesEntry } : {}),
      } } : {}),
    });
  }

  function showConfirmation(requested: boolean) {
    setConfirmation({ email: email.trim(), requested });
    clearPassword();
    if (requested) cooldown.start();
  }

  async function submit() {
    if (activeAction.current || openingSignup || showPausedRegistration || (isSignUp && !cooldown.canResend())) return;
    if (isSignUp && (!admission || Date.now() >= admission.expires)) {
      setAdmission(null);
      clearPassword();
      setError('Your signup check expired. Review your eligibility again.');
      return;
    }
    setEmailTouched(true);
    setPasswordTouched(true);
    if (validateAuthEmail(email)) {
      emailInput.current?.focus();
      return;
    }
    if (validateAuthPassword(password, isSignUp)) {
      passwordInput.current?.focus();
      return;
    }
    const action = start('password');
    if (!action) return;
    dismissNativeAuthKeyboard();

    try {
      if (isSignUp) {
        if (!admission) return;
        const result = await signUp(email, password, admission.ticket, externalInvite, reviewFamily, action.cancellation.signal);
        if (activeAction.current !== action) return;
        if (result.status === 'confirmation-required') showConfirmation(true);
        else clearPassword();
      } else {
        await signIn(email, password, reviewFamily, Platform.OS === 'web' ? webPasswordForm.current : undefined,
          action.cancellation.signal);
        if (activeAction.current === action) clearPassword();
      }
    } catch (caught) {
      if (activeAction.current !== action) return;
      if (caught instanceof AuthActionError && caught.needsConfirmation) showConfirmation(false);
      else if (isSignUp) {
        setAdmission(null);
        clearPassword();
        cooldown.applyThrottle(caught);
        // The Auth response can hide a capacity rejection. Recheck only on a
        // generic rejection, without involving an email or other form data.
        const available = caught instanceof AuthActionError && caught.checkRegistration ? await checkRegistration() : null;
        const wasPossiblySent = caught instanceof AuthActionError && caught.retryAt !== undefined;
        if (activeAction.current === action && (available !== false || wasPossiblySent)) {
          setError(caught instanceof AuthActionError ? caught.message : 'Could not create your account. Try again.');
        }
      } else setError(caught instanceof Error ? caught.message : 'Could not continue. Try again.');
    } finally {
      finish(action);
    }
  }

  async function resend() {
    if (!confirmation || !cooldown.canResend()) return;
    const action = start('resend');
    if (!action) return;
    try {
      await resendConfirmation(confirmation.email, externalInvite, action.cancellation.signal);
      if (activeAction.current !== action) return;
      setConfirmation({ ...confirmation, requested: true });
      cooldown.start();
      setNotice('Confirmation requested. Check for the newest email.');
    } catch (caught) {
      if (activeAction.current === action) {
        if (cooldown.applyThrottle(caught)) setConfirmation({ ...confirmation, requested: false });
        setError(caught instanceof Error ? caught.message : 'Could not send the email. Try again.');
      }
    } finally {
      finish(action);
    }
  }

  async function continueWithProvider(provider: SocialProvider) {
    if (isSignUp) return;
    const action = start(provider);
    if (!action) return;
    dismissNativeAuthKeyboard();
    clearPassword();
    try {
      const switching = statusKey === 'switch-account';
      const result = await signInWithProvider(provider, pastedWebInvite ? null : invite, switching,
        pastedWebInvite ? true : undefined, action.cancellation.signal);
      if (Platform.OS !== 'web' || result === false) finish(action);
    } catch (caught) {
      if (activeAction.current !== action) return;
      setProviderError(caught instanceof AuthActionError ? caught.message : 'Could not open sign-in. Try again.');
      finish(action);
    }
  }

  function openConfirmationRequest() {
    if (activeAction.current) return;
    dismissNativeAuthKeyboard();
    clearPassword();
    setError(null);
    setProviderError(null);
    setRequestingConfirmation(true);
    clearLinkError();
  }

  function exploreSample() {
    if (activeAction.current) return;
    dismissNativeAuthKeyboard();
    // Keep the protected destination in the auth task and pass only the form mode.
    router.push({ pathname: '/preview', params: { from: mode } });
  }

  if (requestingConfirmation) return (
    <RequestConfirmationLink initialEmail={email} nativeHome={nativeHome} familyPaste={pastedWebInvite}
      cooldown={cooldown} onSend={(address, signal) => resendConfirmation(address, externalInvite, signal)}
      backLabel="Back to sign in" goToSignIn={() => {
        if (isSignUp) openForm('sign-in');
        setRequestingConfirmation(false);
      }} />
  );

  if (confirmation) {
    const narrow = Platform.OS === 'web' && width < 480;
    const domainStart = confirmation.email.lastIndexOf('@') + 1;
    // Prefer wrapping before the domain. Let unusually long parts wrap as needed.
    const recipient = Platform.OS === 'web' && domainStart > 0 && domainStart < confirmation.email.length
      ? <>{confirmation.email.slice(0, domainStart)}<wbr />{confirmation.email.slice(domainStart)}</>
      : confirmation.email;
    const resendAction = (
      <AuthButton
        label={cooldown.seconds > 0 ? `Resend in ${cooldown.seconds}s` : confirmation.requested ? 'Resend confirmation email' : 'Send confirmation email'}
        onPress={resend}
        loading={busy === 'resend'}
        disabled={cooldown.seconds > 0}
        secondary={confirmation.requested}
        narrowWebForm={narrow}
      />
    );
    return (
      <AuthFrame title={confirmation.requested ? 'Check your inbox' : 'Confirm your email'}
        glyph={narrow ? undefined : 'mail-outline'} compact={narrow} narrowWebForm={narrow}
        nativeHome={nativeHome} layoutHeight={layoutHeight}>
        <View className="min-w-0 gap-1">
          <Text className="text-sm font-medium text-ink-600 dark:text-ink-300">Email address</Text>
          <Text selectable accessibilityLabel={confirmation.email}
            className="min-w-0 text-base font-semibold leading-6 text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere]">
            {recipient}
          </Text>
        </View>
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          {confirmation.requested
            ? `If you receive a confirmation email, open the newest link ${Platform.OS === 'web' ? 'in this browser' : 'in Mintea on this device'}.`
            : 'Confirm this address to sign in.'}
        </Text>
        {error ? <AuthNotice error>{error}</AuthNotice> : null}
        {notice ? <AuthNotice>{notice}</AuthNotice> : null}
        {!confirmation.requested ? resendAction : null}
        <View className="flex-row flex-wrap gap-x-2">
          <AuthTextButton label="Back to sign in" onPress={() => openForm('sign-in')} />
          <AuthTextButton label="Change email" onPress={() => openForm(mode)} />
        </View>
        {confirmation.requested ? resendAction : null}
        {confirmation.requested ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          {Platform.OS === 'web'
            ? 'Already confirmed? Sign in with this email. Otherwise, check spam. On another browser or device, request and open a fresh link there.'
            : 'Already confirmed? Sign in with this email. Otherwise, check spam. On another device, request and open a fresh link in Mintea there.'}
        </Text> : null}
        {pastedWebInvite ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          After signing in, open Family → Join a family and paste your invitation again.
        </Text> : null}
        <AuthResourceLinks disabled={Boolean(busy)} />
      </AuthFrame>
    );
  }

  if (openingSignup || showPausedRegistration) {
    const narrow = Platform.OS === 'web' && width < 480;
    const unknownRecheck = registration.checked && registration.available === null;
    const availabilityNote = registration.checking ? 'Checking signup availability…' :
      unknownRecheck ? registration.recheck ? signupUnverified : 'Couldn’t check availability. Try again.' : registration.recheck === 'paused' ? stillPaused : '';
    return (
      <AuthFrame title={openingSignup ? 'Checking signup availability…'
        : unknownRecheck ? 'Check signup availability' : 'New accounts are paused'}
        compact narrowWebForm={narrow} layoutHeight={layoutHeight}
        nativeHome={nativeHome} glyph={narrow ? undefined : 'people-outline'} announceDescription
        description={invite || reviewFamily
          ? 'If you already have an account, sign in to review your family invitation.'
          : openingSignup ? 'Mintea is free. If you already have an account, you can sign in now.'
          : unknownRecheck ? 'We need to check availability before you enter any details. You can still sign in.'
          : 'Already have an account? You can still sign in, recover access or manage your information.'}>
        {error || linkError ? <AuthNotice error>{error || linkError}</AuthNotice> : null}
        <AuthButton label="Sign in" narrowWebForm={narrow} onPress={() => openForm('sign-in')} />
        {!openingSignup ? <>
          <AuthButton label="Check availability" secondary narrowWebForm={narrow} onPress={() => {
            if (!registrationRequest.current) void checkRegistration(true);
          }} />
          <Text accessibilityLiveRegion="polite" aria-live="polite" className={availabilityNote
            ? 'text-center text-sm leading-5 text-ink-600 dark:text-ink-300' : 'absolute h-px w-px overflow-hidden'}>
            {availabilityNote}
          </Text>
        </> : null}
        <View className="flex-row flex-wrap justify-center gap-x-2">
          <AuthTextButton label="Resend confirmation" onPress={openConfirmationRequest} />
          {!invite && !reviewFamily ? <AuthTextButton label="Explore a sample household" onPress={exploreSample} /> : null}
        </View>
        <AuthResourceLinks />
      </AuthFrame>
    );
  }

  if (isSignUp && !admission) {
    const narrow = Platform.OS === 'web' && width < 480;
    return (
      <AuthFrame title="Check your eligibility" compact narrowWebForm={narrow} layoutHeight={layoutHeight}
        nativeHome={nativeHome} description="New accounts are for adults in supported areas. Québec isn’t included in this release.">
        {error || linkError ? <AuthNotice error>{error || linkError}</AuthNotice> : null}
        {notice ? <AuthNotice>{notice}</AuthNotice> : null}
        <SignupEligibility narrow={narrow} onChecked={(result) => {
          setError(null);
          setNotice(null);
          setAdmission(result);
        }} onSignIn={() => openForm('sign-in')} onExplore={invite || reviewFamily ? undefined : exploreSample} />
      </AuthFrame>
    );
  }

  // A new iOS route status mounts a fresh frame and focuses its heading.
  // Read the banner with that heading because iOS ignores live regions.
  const headingNotice = iosStatus && notice === status?.notice ? notice : null;
  const providersFirst = statusKey === 'switch-account' && !isSignUp;
  const compactSwitch = providersFirst && width < 768 && layoutHeight <= 640;
  // Use width so opening the web keyboard keeps the form in the same order.
  const compactWebForm = Platform.OS === 'web' && width < 480 && !providersFirst;
  const compactWebSignIn = compactWebForm && !isSignUp;
  const fieldClassName = compactWebForm ? narrowAuthField : '';
  // Let enlarged text move each recovery action onto its own row.
  const recoveryAction = compactWebSignIn ? 'min-w-0 max-w-full web:basis-[8rem] web:grow web:shrink py-[4px]' : undefined;
  const webGoogle = Platform.OS === 'web' && busy === 'google' ? activeAction.current : null;
  const providerButtons = !isSignUp && providers.length ? (
    <View className="gap-2">
      <Text className="text-center text-sm leading-5 text-ink-600 dark:text-ink-300">For an existing Mintea account only</Text>
      {providerError ? <AuthNotice error>{providerError}</AuthNotice> : null}
      {providers.map((provider) => (
        <AuthButton key={provider}
          ref={Platform.OS === 'web' && provider === 'google' ? googleButton : undefined}
          label={provider === 'google' ? busy === 'google' ? 'Opening Google…' : status?.googleLabel ?? 'Continue with Google' : 'Sign in with Apple'}
          icon={provider === 'google' ? 'logo-google' : 'logo-apple'} onPress={() => continueWithProvider(provider)}
          narrowWebForm={compactWebForm}
          secondary loading={busy === provider} disabled={Boolean(busy && busy !== provider)} />
      ))}
      {webGoogle ? <AuthButton label="Cancel sign-in" narrowWebForm={compactWebForm} secondary onPress={() => {
        if (activeAction.current !== webGoogle) return;
        focusAfterGoogleCancel.current = true;
        cancelGoogle();
        setNotice('Sign-in canceled. Choose how to sign in.');
      }} /> : null}
      {nativeProvider ? <AuthButton label="Cancel sign-in" secondary onPress={() => {
        if (cancelNativeProvider()) setNotice('Sign-in canceled. Choose how to sign in.');
      }} /> : null}
    </View>
  ) : null;
  const providersAfterPassword = !providersFirst && providerButtons ? <><AuthDivider />{providerButtons}</> : null;

  return (
    <AuthFrame
      key={iosStatus ?? undefined}
      title={isSignUp ? 'Create your account' : shortcut ? homeShortcutSignInTitle[shortcut.action] : 'Sign in to Mintea'}
      headingNotice={headingNotice}
      nativeHome={nativeHome}
      compact={compactSwitch || compactWebForm}
      narrowWebForm={compactWebForm}
      layoutHeight={layoutHeight}
      description={invite || reviewFamily ? 'Use the email address your family invitation was sent to.'
        : compactSwitch ? undefined : status?.subtitle ?? (isSignUp ? undefined : signInDestinationHint(authTask.peek()))}
    >
      {linkNotice ? <AuthNotice error>{linkNotice}</AuthNotice> : null}
      {notice ? <AuthNotice readWithHeading={Boolean(headingNotice)}>{notice}</AuthNotice> : null}
      {pastedWebInvite ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        {providers.includes('google')
          ? 'If you use Google or follow an email link, paste the invitation again after signing in.'
          : 'If you follow an email link, paste the invitation again after signing in.'}
      </Text> : null}
      {providersFirst && providerButtons ? <>{providerButtons}<AuthDivider label={compactSwitch ? 'or use email' : 'or'} /></> : null}
      <Field
        ref={emailInput}
        className={fieldClassName}
        label="Email address"
        value={email}
        onPressIn={() => { focusAfterPasswordCancel.current = false; }}
        onChangeText={(value) => {
          if (value.trim().toLowerCase() !== email.trim().toLowerCase()) {
            webPasswordForm.current = {};
            clearCooldown();
          }
          setEmail(value);
          setError(null);
        }}
        onBlur={() => { if (email) setEmailTouched(true); }}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        autoComplete={isSignUp ? 'email' : 'username'}
        textContentType={isSignUp ? 'emailAddress' : 'username'}
        keyboardType="email-address"
        editable={!busy}
        {...authKeyboardSubmit}
        onSubmitEditing={() => {
          setEmailTouched(true);
          if (!validateAuthEmail(email)) passwordInput.current?.focus();
        }}
        returnKeyType="next"
        {...(emailError ? { error: emailError } : {})}
      />
      <AuthPasswordField
        key={mode}
        ref={passwordInput}
        className={fieldClassName}
        label={isSignUp ? 'Create password' : 'Password'}
        value={password}
        onChangeText={(value) => { setPassword(value); setError(null); }}
        onBlur={() => { if (password) setPasswordTouched(true); }}
        autoComplete={isSignUp ? 'new-password' : 'current-password'}
        textContentType={isSignUp ? 'newPassword' : 'password'}
        editable={!busy}
        onSubmitEditing={submit}
        narrowWebForm={compactWebForm}
        returnKeyType="go"
        error={passwordError}
        {...(isSignUp ? { description: `At least ${MIN_PASSWORD_LENGTH} characters.` } : {})}
      />
      {error ? <AuthNotice error>{error}</AuthNotice> : null}
      <AuthButton
        narrowWebForm={compactWebForm}
        label={isSignUp ? (cooldown.seconds > 0 ? `Try again in ${cooldown.seconds}s` : 'Create account') : 'Sign in'}
        onPress={submit}
        loading={busy === 'password'}
        disabled={Boolean(busy && busy !== 'password') || (isSignUp && cooldown.seconds > 0)}
      />
      {busy === 'password' ? <AuthButton label={isSignUp ? 'Stop waiting' : 'Cancel sign-in'} secondary narrowWebForm={compactWebForm} onPress={cancelPasswordSignIn} /> : null}
      {compactWebForm ? providersAfterPassword : null}
      {!isSignUp ? (
        <View className={`flex-row flex-wrap justify-center ${compactWebSignIn ? 'gap-x-2 gap-y-1' : 'gap-x-1'}`}>
          <AuthTextButton label="Forgot your password?" onPress={() => openPasswordHelp()} disabled={Boolean(busy)} className={recoveryAction} />
          <AuthTextButton label="Resend confirmation" onPress={openConfirmationRequest} disabled={Boolean(busy)} className={recoveryAction} />
        </View>
      ) : null}
      <View className="flex-row flex-wrap items-center justify-center">
        <Text className="text-sm text-ink-600 dark:text-ink-300">
          {isSignUp ? 'Already have an account?' : 'New to Mintea?'}
        </Text>
        <AuthTextButton
          label={isSignUp ? 'Sign in' : 'Check signup availability'}
          onPress={() => openForm(isSignUp ? 'sign-in' : 'sign-up')}
          disabled={Boolean(busy)}
        />
      </View>
      {isSignUp ? <AuthTextButton label="Review eligibility" disabled={Boolean(busy)} onPress={() => {
        setAdmission(null); clearPassword(); setEmail(''); setError(null);
      }} /> : null}
      {!isSignUp && !providers.includes('google') ? (
        <View className="items-center">
          <AuthTextButton label={passwordSetupLabel} onPress={() => openPasswordHelp(true)} disabled={Boolean(busy)} />
        </View>
      ) : null}
      {!compactWebForm ? providersAfterPassword : null}
      <AuthResourceLinks disabled={Boolean(busy)} helpHref={Platform.OS === 'web' && !isSignUp && !statusKey &&
        typeof taskEntry === 'string' && authTask.peek() === accountDeletionReviewPath
        ? { pathname: '/help', params: { topic: 'sign-in', task: taskEntry } } : '/help'} />
      {(Platform.OS !== 'web' || isSignUp) && !invite && !reviewFamily && !linkError ? (
        <View className="items-start gap-0.5 border-t border-ink-200 pt-2 dark:border-ink-800">
          <AuthTextButton label="Explore a sample household" disabled={Boolean(busy)} onPress={exploreSample} />
          <Text className="px-2 text-sm leading-5 text-ink-600 dark:text-ink-300">Try Mintea with fictional data.</Text>
        </View>
      ) : null}
    </AuthFrame>
  );
}
