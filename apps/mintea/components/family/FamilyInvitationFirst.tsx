import { useId, useRef } from 'react';
import { useNavigation } from 'expo-router';
import { Platform, Pressable, Text, View } from 'react-native';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { useAuth } from '../../lib/auth';
import { useRouteModal } from '../../lib/routeModal';
import { familyInvitationsOpen } from '../../lib/familyLaunchScope';

const hint = 'Use your invitation before adding accounts or saving a budget.';

export function FamilyInvitationFirst({ householdId, fallback, disabled = false, canOpen }: {
  householdId: string;
  fallback: () => unknown;
  disabled?: boolean;
  canOpen?: () => boolean;
}) {
  const { queryViewer, sessionScope, isCurrentSession } = useAuth();
  const access = useAccountAccess();
  const navigation = useNavigation();
  const open = useRouteModal();
  const trigger = useRef<View>(null);
  const descriptionId = useId();

  function canOfferJoin() {
    return Boolean(familyInvitationsOpen && queryViewer && access &&
      access.monitor.getSnapshot().recoveryExit?.scope !== sessionScope &&
      access.monitor.isSoloOwnerWithNoAccounts(queryViewer, householdId));
  }

  if (!canOfferJoin()) return null;

  return (
    <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel="Join a family"
      {...(Platform.OS === 'web' ? { 'aria-describedby': descriptionId } : { accessibilityHint: hint })}
      disabled={disabled} accessibilityState={{ disabled }}
      className={`min-h-[44px] min-w-0 justify-center gap-0.5 rounded-lg px-2 py-1.5 android:min-h-[48px]
        focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600
        hover:bg-ink-100 active:bg-ink-200 dark:focus-visible:ring-mint-300 dark:hover:bg-ink-800 dark:active:bg-ink-700 ${disabled ? 'opacity-50' : ''}`}
      onPress={() => {
        if (disabled || !navigation.isFocused() || !isCurrentSession() || !canOfferJoin() || canOpen?.() === false) return;
        open('/family/accept', trigger.current, fallback);
      }}>
      <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300 web:[overflow-wrap:anywhere]">Join a family</Text>
      <Text nativeID={descriptionId} className="text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">{hint}</Text>
    </Pressable>
  );
}
