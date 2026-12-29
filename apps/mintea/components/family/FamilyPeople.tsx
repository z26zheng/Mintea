import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform, Pressable, Text, TextInput, View } from 'react-native';
import * as Linking from 'expo-linking';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  createFamilyInvitation, fetchProfile, renameFamily, revokeFamilyInvitation, updateReviewedFamilyMemberRole,
  type FamilyMemberRoleReview, type FamilyWorkspace,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { browserFamilyInviteUrl, productionFamilyInviteUrl, validateAuthEmail } from '../../lib/authFlow';
import { familyInvitationsOpen } from '../../lib/familyLaunchScope';
import { useFamilyReveal } from './useFamilyReveal';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Badge, Button, Card, ErrorNotice, Field, IconBadge } from '../ui';

type Section = 'people' | 'invitations';
type OwnerAction =
  | { kind: 'name'; name: string }
  | { kind: 'invite'; email: string }
  | { kind: 'revoke'; id: string; email: string }
  | ({ kind: 'role'; name: string } & FamilyMemberRoleReview);
type Review = Exclude<OwnerAction, { kind: 'name' }>;
type GeneratedInvite = { id: string; email: string; expiresAt: string; link: string; isCurrent: () => boolean };
type OwnerRequest = { action: OwnerAction; isCurrent: () => boolean };

const heading = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const focus = 'min-h-11 justify-center rounded-lg px-2.5 hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-700 dark:hover:bg-ink-800 dark:focus-visible:ring-mint-300';

function inviteUrl(token: string) {
  const authUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const siteUrl = process.env.EXPO_PUBLIC_MINTEA_SITE_URL;
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const previewOrigin = process.env.EXPO_PUBLIC_MINTEA_WEB_ORIGIN;
    return browserFamilyInviteUrl(token, window.location.origin, { authUrl, siteUrl, previewOrigin }) ??
      `mintea://family/accept?token=${encodeURIComponent(token)}`;
  }
  return productionFamilyInviteUrl(token, authUrl, siteUrl) ??
    Linking.createURL('/family/accept', { queryParams: { token } });
}

function inviteMailto({ email, link }: Pick<GeneratedInvite, 'email' | 'link'>) {
  const subject = encodeURIComponent('Join my Mintea family');
  const body = encodeURIComponent(
    `I invited you to share selected financial accounts in Mintea. Open this link to review and join:\n\n${link}\n\nThe invitation works only for ${email}.`,
  );
  return `mailto:${encodeURIComponent(email)}?subject=${subject}&body=${body}`;
}

function reviewCopy(review: Review) {
  if (review.kind === 'invite') return {
    title: 'Replace pending invitation?',
    message: `The previous link for ${review.email} will stop working. Send them the new link after you create it.`,
    action: 'Replace invitation',
  };
  if (review.kind === 'revoke') return {
    title: 'Revoke invitation?',
    message: `${review.email} will no longer be able to join with this link.`,
    action: 'Revoke invitation',
  };
  return review.role === 'owner' ? {
    title: 'Grant owner access?',
    message: familyInvitationsOpen ? `${review.name} will be able to invite people, manage roles and rename the family.`
      : `${review.name} will be able to manage roles and rename the family.`,
    action: 'Make owner',
  } : {
    title: 'Change to member?',
    message: `${review.name} will keep access to Family accounts and lose the ability to manage the family.`,
    action: 'Make member',
  };
}

export function FamilyPeople({ workspace, readerId, checking, section, afterMembers }: {
  workspace: FamilyWorkspace;
  readerId: string;
  checking: boolean;
  section: Section;
  afterMembers?: ReactNode;
}) {
  const { client, sessionScope, isCurrentSession } = useAuth();
  const queryClient = useQueryClient();
  const writing = useRef(false);
  const emailInput = useRef<TextInput>(null);
  const inviteTrigger = useRef<View>(null);
  const sectionHeading = useRef<Text>(null);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState<string>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [review, setReview] = useState<Review | null>(null);
  const [invite, setInvite] = useState<GeneratedInvite | null>(null);
  const [showLink, setShowLink] = useState(false);
  const householdId = workspace.household.id;
  const owner = workspace.members.find((member) => member.user_id === readerId && member.role === 'owner');
  const actorMembershipToken = owner?.membership_token;
  const ownerScope = useMemo(() => ({}), [householdId, readerId, actorMembershipToken, sessionScope]);
  const ownerView = useRef(ownerScope);
  ownerView.current = ownerScope;
  const isOwner = Boolean(owner);
  const invites = isOwner ? workspace.invitations.filter((invitation) =>
    invitation.household_id === householdId && Date.parse(invitation.expires_at) > Date.now()) : [];
  const availableInvite = familyInvitationsOpen && !checking && invite?.isCurrent() &&
    invites.some(({ id }) => invite.id === id) ? invite : null;
  const canCopy = Platform.OS === 'web' && typeof navigator !== 'undefined' && Boolean(navigator.clipboard);
  const { reveal, rowRef } = useFamilyReveal(!checking && section === 'invitations');

  const write = useMutation({
    mutationFn: async ({ action, isCurrent }: OwnerRequest) => {
      if (!familyInvitationsOpen && action.kind === 'invite') throw new Error('Family invitations are paused.');
      if (!isCurrent()) throw new Error('Your family access changed. Refresh to try again.');
      const profile = await fetchProfile(client);
      if (!isCurrent() || profile.id !== readerId || profile.household_id !== householdId) {
        throw new Error('Your family access changed. Refresh to try again.');
      }
      switch (action.kind) {
        case 'name':
          await renameFamily(client, action.name);
          return { notice: 'Family name saved.' };
        case 'invite':
          return { invitation: await createFamilyInvitation(client, action.email), notice: 'Invitation created.' };
        case 'revoke':
          return { notice: await revokeFamilyInvitation(client, action.id) ? 'Invitation revoked.' : 'Invitation no longer available.' };
        case 'role':
          await updateReviewedFamilyMemberRole(client, action);
          return { notice: 'Family role updated.' };
      }
    },
    onSuccess: async (result, { action, isCurrent }) => {
      if (!isCurrent()) return;
      if (result.invitation) {
        const issued = result.invitation;
        setInvite({ id: issued.id, email: issued.email, expiresAt: issued.expires_at, link: inviteUrl(issued.token), isCurrent });
        setEmail('');
        setShowLink(false);
        reveal([], [issued.id], inviteTrigger.current);
      } else if (action.kind === 'revoke') {
        setInvite((current) => current?.id === action.id ? null : current);
      } else if (action.kind === 'name') setNameDraft(null);
      setNotice(result.notice);
      await queryClient.invalidateQueries({ queryKey: ['family'] });
      if (isCurrent()) setReview(null);
    },
    onError: (cause, request) => {
      if (request.isCurrent()) setError(cause instanceof Error ? cause.message : 'Could not update your family. Try again.');
    },
    onSettled: () => { writing.current = false; },
    gcTime: 0,
  });
  const busy = checking || write.isPending;

  function run(action: OwnerAction) {
    const isCurrent = () => ownerView.current === ownerScope && isCurrentSession();
    if ((!familyInvitationsOpen && action.kind === 'invite') || !isOwner || busy || writing.current || !isCurrent()) return;
    writing.current = true;
    setError(undefined);
    setNotice(undefined);
    write.mutate({ action, isCurrent });
  }

  function canShare(invitation: GeneratedInvite) {
    return familyInvitationsOpen && invitation.isCurrent() && Date.parse(invitation.expiresAt) > Date.now();
  }

  function openReview(action: Review) {
    if ((!familyInvitationsOpen && action.kind === 'invite') || busy || !isOwner) return;
    setError(undefined);
    setReview(action);
  }

  function inspectInvite() {
    if (!familyInvitationsOpen || busy || !isOwner) return;
    const validation = validateAuthEmail(email);
    setEmailError(validation);
    if (validation) { emailInput.current?.focus(); return; }
    const address = email.trim().toLowerCase();
    if (invites.some((invitation) => invitation.email.toLowerCase() === address)) {
      openReview({ kind: 'invite', email: address });
    } else run({ kind: 'invite', email: address });
  }

  const confirmation = review ? reviewCopy(review) : null;
  return (
    <View className="gap-4">
      {notice ? <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm font-semibold text-mint-800 dark:text-mint-200">{notice}</Text> : null}
      {error && !review ? <ErrorNotice message={error} /> : null}
      {section === 'people' ? (
        <>
          <Card className="overflow-hidden">
            <View className="gap-1 px-4 py-3.5 sm:px-5">
              <Text ref={sectionHeading} tabIndex={-1} accessibilityRole="header" aria-level={3} className={heading}>Family members</Text>
              <Text className={detail}>Members can see each other’s names, email addresses and roles. Members can edit shared data. Owners manage membership.</Text>
            </View>
            {workspace.members.map((member) => {
              const self = member.user_id === readerId;
              const name = member.display_name || member.email;
              const next = member.role === 'owner' ? 'member' : 'owner';
              return (
                <View key={member.user_id} className="flex-row flex-wrap items-center gap-x-3 gap-y-1 border-t border-ink-100 px-4 py-3 dark:border-ink-800 sm:px-5">
                  <IconBadge name={member.role === 'owner' ? 'key-outline' : 'person-outline'} size={34} tone={self ? 'accent' : 'neutral'} />
                  <View className="min-w-[110px] flex-1">
                    <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{name}{self ? ' · You' : ''}</Text>
                    {member.display_name && member.display_name !== member.email ? <Text className={`${detail} web:[overflow-wrap:anywhere]`}>{member.email}</Text> : null}
                  </View>
                  <Badge label={member.role === 'owner' ? 'Owner' : 'Member'} tone={member.role === 'owner' ? 'accent' : 'neutral'} />
                  {actorMembershipToken && !self ? (
                    <Pressable accessibilityRole="button" accessibilityLabel={`Make ${name} ${next === 'owner' ? 'an owner' : 'a member'}`} disabled={busy}
                      onPress={() => openReview({
                        kind: 'role', name, householdId, actorMembershipToken, userId: member.user_id,
                        targetMembershipToken: member.membership_token, expectedRole: member.role, role: next,
                      })} className={focus}>
                      <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">Change role</Text>
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
          </Card>
          {afterMembers}
          {isOwner ? (
            <Card className="gap-3 p-4 sm:p-5">
              <View className="flex-row flex-wrap items-center justify-between gap-2">
                <Text accessibilityRole="header" aria-level={3} className={heading}>Family name</Text>
                {nameDraft === null ? <Button label="Edit name" variant="secondary" disabled={busy} onPress={() => setNameDraft(workspace.household.name)} /> : null}
              </View>
              {nameDraft === null ? <Text className={detail}>{workspace.household.name}</Text> : (
                <>
                  <Field label="Family name" value={nameDraft} onChangeText={setNameDraft} maxLength={80} editable={!busy}
                    submitBehavior="submit" onSubmitEditing={() => {
                      if (nameDraft.trim() && nameDraft.trim() !== workspace.household.name) run({ kind: 'name', name: nameDraft.trim() });
                    }} />
                  <View className="flex-row flex-wrap gap-2">
                    <Button label="Save name" disabled={busy || !nameDraft.trim() || nameDraft.trim() === workspace.household.name}
                      loading={write.isPending && write.variables?.action.kind === 'name'} onPress={() => run({ kind: 'name', name: nameDraft.trim() })} />
                    <Button label="Cancel" variant="ghost" disabled={busy} onPress={() => setNameDraft(null)} />
                  </View>
                </>
              )}
            </Card>
          ) : null}
        </>
      ) : (
        <>
          <Card className="gap-2 p-4 sm:p-5">
            <Text ref={sectionHeading} tabIndex={-1} accessibilityRole="header" aria-level={3} className={heading}>
              {familyInvitationsOpen && isOwner ? 'Invite a family member' : 'Family invitations'}
            </Text>
            <Text className={detail}>{!familyInvitationsOpen ? (isOwner ? 'New invitations are paused. You can still revoke a pending invitation.' : 'New invitations are paused.')
              : isOwner ? 'Create a private link for someone with a new or empty Mintea account, then send it to them. It works only for their email and expires after 7 days. Members can see each other’s email addresses and display names.'
              : 'An owner can invite someone with a new or empty Mintea account.'}</Text>
            {familyInvitationsOpen && isOwner ? (
              <View className="gap-3 pt-1">
                <Field ref={emailInput} label="Email address" value={email} autoComplete="email" editable={!busy}
                  keyboardType="email-address" autoCapitalize="none" autoCorrect={false} spellCheck={false}
                  onChangeText={(value) => { setEmail(value); setEmailError(undefined); }} submitBehavior="submit"
                  returnKeyType="go" onSubmitEditing={inspectInvite} error={emailError} />
                <Button ref={inviteTrigger} label="Create invitation" onPress={inspectInvite} disabled={busy}
                  loading={write.isPending && write.variables?.action.kind === 'invite'} className="self-start" />
              </View>
            ) : null}
          </Card>
          {availableInvite ? (
            <Card className="items-start gap-3 border-mint-200 bg-mint-50 p-4 dark:border-mint-900 dark:bg-mint-950/40 sm:p-5">
              <Text ref={(node) => rowRef(availableInvite.id, node)} tabIndex={-1} accessibilityRole="header" aria-level={3} className={heading}>Invitation link ready</Text>
              <Text className={`${detail} web:[overflow-wrap:anywhere]`}>
                Send this private link to {availableInvite.email}. Copy it or open an email draft and send it from your mail app.
              </Text>
              <Text className={detail}>Expires {new Date(availableInvite.expiresAt).toLocaleDateString()}</Text>
              <View className="flex-row flex-wrap gap-2">
                {canCopy ? <Button label="Copy link" variant="secondary" disabled={busy} onPress={() => {
                  if (!canShare(availableInvite)) return;
                  void navigator.clipboard.writeText(availableInvite.link).then(() => {
                    if (canShare(availableInvite)) setNotice('Invitation link copied. Send it privately.');
                  }).catch(() => {
                    if (!canShare(availableInvite)) return;
                    setShowLink(true);
                    setError('Could not copy the invitation. Select the link to copy it.');
                  });
                }} /> : null}
                <Button label="Open email draft" variant="secondary" disabled={busy} onPress={() => {
                  if (!canShare(availableInvite)) return;
                  void Linking.openURL(inviteMailto(availableInvite)).catch(() => {
                    if (!canShare(availableInvite)) return;
                    setShowLink(true);
                    setError('Could not open an email app. You can copy the invitation link.');
                  });
                }} />
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: showLink }} aria-expanded={showLink}
                  onPress={() => { if (canShare(availableInvite)) setShowLink(!showLink); }} className={focus}>
                  <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">{showLink ? 'Hide link' : 'Show link'}</Text>
                </Pressable>
              </View>
              {showLink ? <Text selectable className="w-full rounded-xl bg-white p-3 text-sm text-ink-800 dark:bg-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]">{availableInvite.link}</Text> : null}
            </Card>
          ) : null}
          {isOwner ? (
            <Card className="overflow-hidden">
              <Text accessibilityRole="header" aria-level={3} className={`${heading} px-4 py-3.5 sm:px-5`}>Pending invitations</Text>
              {!invites.length ? <Text className={`${detail} px-4 pb-4 sm:px-5`}>No pending invitations.</Text> : null}
              {invites.map((invitation) => (
                <View key={invitation.id} className="flex-row flex-wrap items-center gap-2 border-t border-ink-100 px-4 py-2.5 dark:border-ink-800 sm:px-5">
                  <View className="min-w-[136px] flex-1">
                    <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{invitation.email}</Text>
                    <Text className={detail}>Expires {new Date(invitation.expires_at).toLocaleDateString()}</Text>
                  </View>
                  {familyInvitationsOpen && invitation.id !== availableInvite?.id ? (
                    <Pressable accessibilityRole="button" accessibilityLabel={`Replace invitation for ${invitation.email}`} disabled={busy}
                      onPress={() => openReview({ kind: 'invite', email: invitation.email })} className={focus}>
                      <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">Replace link</Text>
                    </Pressable>
                  ) : null}
                  <Pressable accessibilityRole="button" accessibilityLabel={`Revoke invitation for ${invitation.email}`} disabled={busy}
                    onPress={() => openReview({ kind: 'revoke', id: invitation.id, email: invitation.email })} className={focus}>
                    <Text className="text-sm font-semibold text-red-700 dark:text-red-300">Revoke</Text>
                  </Pressable>
                </View>
              ))}
            </Card>
          ) : null}
        </>
      )}
      {review && confirmation && isOwner ? (
        <>
          {!checking ? <DialogFocusReturn fallback={sectionHeading} /> : null}
          <BudgetDialog visible={!checking} headingLevel={2} title={confirmation.title} close={() => setReview(null)} busy={write.isPending}>
            <Text className={detail}>{confirmation.message}</Text>
            {error ? <ErrorNotice message={error} /> : null}
            <View className="flex-row flex-wrap gap-2">
              <Button label={confirmation.action} variant={review.kind === 'revoke' ? 'danger' : 'primary'}
                loading={write.isPending} disabled={busy} onPress={() => run(review)} />
              <Button label="Cancel" variant="secondary" disabled={busy} onPress={() => setReview(null)} />
            </View>
          </BudgetDialog>
        </>
      ) : null}
    </View>
  );
}
