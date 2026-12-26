-- Run as the operator in a dedicated Sandbox rehearsal database. Grant the
-- non-login role only to the server login that handles Teller enrollment.
begin;

create role mintea_teller_challenge_store nologin noinherit;
create schema mintea_teller_sandbox;
revoke all on schema mintea_teller_sandbox from public;

create table mintea_teller_sandbox.challenges (
  nonce_digest bytea primary key check (octet_length(nonce_digest) = 32),
  scope_digest bytea not null unique check (octet_length(scope_digest) = 32),
  account_id text not null check (account_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
  institution_id text not null check (institution_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
  expires_at_ms bigint not null check (expires_at_ms > 0)
);

create index teller_challenge_expiry on mintea_teller_sandbox.challenges (expires_at_ms, nonce_digest);

alter table mintea_teller_sandbox.challenges enable row level security;
create policy teller_challenge_store_access on mintea_teller_sandbox.challenges
  to mintea_teller_challenge_store using (true) with check (true);

revoke all on table mintea_teller_sandbox.challenges from public;
grant usage on schema mintea_teller_sandbox to mintea_teller_challenge_store;
grant select, insert, delete on table mintea_teller_sandbox.challenges to mintea_teller_challenge_store;

commit;
