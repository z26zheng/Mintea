import { withLedgerFixture } from '../../scripts/local-ledger-fixture.mjs';

// Only for disposable databases. Ordinary and historical cases stay closed.
export const notificationMailCapacitySql = `
  update mintea_mail.send_capacity
    set approved_until = clock_timestamp() + interval '1 day',
        product_per_second = 100, product_24h = 10000, product_31d = 50000,
        optional_24h = 9000, optional_31d = 49000
    where singleton;
`;

export const mailReviewId = '15b40000-0000-4000-8000-000000000001';
export const mailSenderIdentity = '15b40000-0000-4000-8000-000000000002';
export const fixtureAppOrigin = 'https://accounts.example.com';
export const fixtureProjectOrigin = 'https://mintea.example.com';
export const fixtureSender = 'Mintea <alerts@example.test>';
export const fixtureReplyTo = 'contact@example.test';

export function notificationMailReviewSql(app = fixtureAppOrigin, project = fixtureProjectOrigin) {
  return `
    insert into mintea_mail.optional_sender_review (singleton,review_id,sender_identity,sender,reply_to,
      legal_name,postal_address,app_origin,project_origin,evidence_reference,reviewed_at,approved_until)
    values (true,'${mailReviewId}','${mailSenderIdentity}','${fixtureSender}','${fixtureReplyTo}',
      'Fictional Mail Sender','1 Fixture Lane, Testville','${app}','${project}','fixture-review',
      clock_timestamp(),clock_timestamp() + interval '1 day');
  `;
}

export const notificationMailConsentFixtureSql = `
  -- Existing fixtures enable individual topics as the disposable operator.
  -- Supply fictional reviewed proof for those earlier test entry points only.
  create function mintea_mail.fixture_optional_consent() returns trigger
  language plpgsql security definer set search_path = '' as $$
  begin
    insert into mintea_mail.optional_consent(recipient_id,topic,consent_id,sender_identity,disclosure,granted_at,address_binding)
    select new.user_id,new.notification_kind,new.email_consent_id,'${mailSenderIdentity}','optional-alerts-v1',
      clock_timestamp(),sha256(convert_to(new.email_consent_id::text || ':' || lower(u.email), 'UTF8'))
    from auth.users u where u.id = new.user_id and new.email_consent_id is not null
    on conflict (consent_id) do nothing;
    return new;
  end
  $$;
  revoke all on function mintea_mail.fixture_optional_consent() from public,anon,authenticated,service_role;
  create trigger fixture_optional_consent after insert or update of email_enabled on public.notification_preferences
    for each row when (new.email_enabled) execute function mintea_mail.fixture_optional_consent();
`;

export function withNotificationMailFixture(run, signal, { fixtureSql = '', app, project, reviewedConsentFixture = true, ...options } = {}) {
  return withLedgerFixture(run, signal, { ...options,
    fixtureSql: notificationMailCapacitySql + notificationMailReviewSql(app, project)
      + (reviewedConsentFixture ? notificationMailConsentFixtureSql : '') + fixtureSql,
  });
}
