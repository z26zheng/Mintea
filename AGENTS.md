# Agent instructions

These instructions apply to the entire repository. Read `CONTRIBUTING.md` before
changing or testing the application.

## Test identities and Plaid Sandbox

- Mintea authentication and Plaid Link authentication are separate.
  `user_good` / `pass_good` (and MFA `1234`) are Plaid Sandbox credentials; they
  never sign a user into Mintea.
- A developer's personal Mintea account gets its own household. RLS prevents it
  from seeing the shared E2E household. Before opening Plaid Link, a maintainer
  must confirm that personal household has `plaid_environment = 'sandbox'`.
- The shared development project also has a disposable, passwordless E2E identity,
  `mintea-e2e@example.com`, for tests that need the existing fixture dataset. It
  has no shared password and no password belongs in the vault.
- A maintainer signs the E2E identity in with
  `python3 scripts/e2e_household.py login`, which generates a one-time admin link.
  Treat that link as an authentication credential: never place it in a commit,
  PR, issue, chat, screenshot, or rendered command output. **This repository is
  public**, so anything written to it is disclosed on push, before review. An agent
  may generate the link only when the user has explicitly approved a secure delivery
  destination; otherwise ask the maintainer to run the command locally and deliver
  it. A secure destination is one the user would send a password through — a
  password manager's share feature or an end-to-end encrypted message. Chat, email
  and anything an agent can read back do not qualify.
- The command only works for a maintainer. It reads the project's `service_role`
  key via `supabase projects api-keys`, so it needs `supabase link` plus a CLI
  session with access to the shared Supabase project. Vault access alone is not
  enough, and no agent can grant itself either. An agent cannot complete onboarding
  unaided: creating a Supabase account and running an interactive `supabase login`
  both belong to the user.
- If `login` reports that the identity does not exist, the fixture was torn down.
  Re-creating it with `clone` is the user's decision to make, not a workaround to
  reach for — say that it is missing and stop.
- Do not run `clone` or `teardown` merely to sign in. Those commands create or
  destroy the disposable fixture and require explicit fixture-maintenance intent.

See `README.md` under *End-to-end testing* and `CONTRIBUTING.md` under *Test
accounts* for the complete workflow.
