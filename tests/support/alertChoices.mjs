import assert from 'node:assert/strict';

export async function setAlertEmailChoice(api, userId, householdId, kind, enabled) {
  const { data, error } = await api.from('notification_preferences').select('email_choice_version')
    .eq('user_id', userId).eq('notification_kind', kind).maybeSingle();
  assert.ifError(error);
  const saved = await api.rpc('set_alert_email_preference', {
    p_user_id: userId, p_household_id: householdId, p_kind: kind,
    p_enabled: enabled, p_expected: data?.email_choice_version ?? null,
  });
  assert.ifError(saved.error);
}

export async function enableWeeklyReviewEmail(api, userId, householdId, inAppEnabled = true) {
  const saved = await api.rpc('set_weekly_review_preference', {
    p_in_app_enabled: inAppEnabled, p_email_enabled: null,
  });
  assert.ifError(saved.error);
  await setAlertEmailChoice(api, userId, householdId, 'weekly-review', true);
}
