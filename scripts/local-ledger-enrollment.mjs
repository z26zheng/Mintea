// Disposable ledger and PGlite fixtures create fictional readers directly in
// their simulated Auth schema. Give those rows an explicit US adult check via
// the same public preflight as the client, after verifying the default hold.
// No role, email, domain, flag or fixture shortcut is special in the app.
export const simulatedAuthColumns = `
  alter table auth.users
    add column if not exists raw_app_meta_data jsonb default '{"provider":"email"}',
    add column if not exists encrypted_password text default 'fixture',
    add column if not exists invited_at timestamptz,
    add column if not exists is_anonymous boolean default false,
    add column if not exists is_sso_user boolean default false,
    add column if not exists phone text;`;

export const fictionalSignup = `
  do $fixture$
  begin
    if to_regclass('mintea_registration.launch') is null then return; end if;
    if to_regclass('auth.identities') is not null then raise exception 'Expected simulated Auth'; end if;
    ${simulatedAuthColumns}
    update mintea_registration.launch set us_email = true where singleton;
    create function auth.qa_approve_reader() returns trigger language plpgsql set search_path = '' as $$
    begin
      new.raw_user_meta_data := coalesce(new.raw_user_meta_data, '{}'::jsonb) ||
        jsonb_build_object('mintea_signup', public.begin_mintea_signup('US', true, 'manual-account-2026-12-28'));
      return new;
    end;
    $$;
    create trigger qa_approve_reader before insert on auth.users
      for each row execute function auth.qa_approve_reader();
  end
  $fixture$;`;

// Historical sharing tests exercise the old paths on disposable readers.
// Apply only after catalog verification. No production configuration, role
// or request parameter allows the app to reopen these paths.
export const fictionalFamily = `
  do $fixture$
  begin
    if to_regnamespace('mintea_family_launch') is null then return; end if;
    if to_regclass('auth.identities') is not null then raise exception 'Expected simulated Auth'; end if;
    alter table public.accounts disable trigger hold_family_sharing;
    alter table public.household_members disable trigger hold_family_join;
    alter table public.family_invitations disable trigger hold_family_invitation;
    grant execute on function public.create_family_invitation(text,text),
      public.preview_family_invitation(text), public.accept_family_invitation(text),
      public.accept_reviewed_family_invitation(text,text) to authenticated;
  end
  $fixture$;`;

export const fictionalEnrollment = fictionalSignup + fictionalFamily;
