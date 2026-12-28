# Public privacy release checks

Run the signed-out browser rehearsal before approving public Privacy, Help and
Delete Account links for a release. The rehearsal opens the actual Metro export
at both public origin names inside an isolated Chromium profile. It fulfills
requests from the local artifact using the repository's Vercel rewrites and
blocks outside network access. The only backend response is a fictional
registration availability result.

For each host, the check opens the three routes directly and follows their
links on Home with JavaScript enabled and disabled. It verifies the final
address, readable route-specific content, keyboard-operable links, configured
publisher and support address, and the link to the private deletion review.
It opens Privacy from the signup screen before entering any details. It checks
that Privacy explains the server-side synchronization token and that Home has
no blanket “No credential storage” claim. Two faulty fixture responses
confirm that HTTP 200 can still redirect to Home or render Home content at the
requested address. Both cases fail the rendered-page check.

## Run against a local export

Use Node 22, the installed workspace dependencies, Playwright Core and
its headless Chromium. Run from a dedicated Mintea worktree. The build
command supplies only fictional contact and client settings and produces a
revision-stamped export.

```sh
export MINTEA_PRIVACY_WEB_REVISION="$(git rev-parse HEAD)"
env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" \
  EXPO_NO_DOTENV=1 EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 \
  NPM_CONFIG_OFFLINE=true NPM_CONFIG_USERCONFIG=/dev/null \
  VERCEL_ENV=production VERCEL_GIT_COMMIT_SHA="$MINTEA_PRIVACY_WEB_REVISION" \
  EXPO_PUBLIC_SUPABASE_URL=https://mintea-privacy-fixture.test \
  EXPO_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_privacy_fixture \
  EXPO_PUBLIC_MINTEA_SITE_URL=https://mintea-ai.app \
  EXPO_PUBLIC_MINTEA_PUBLISHER_NAME='Mintea Privacy Fixture' \
  EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL=privacy-fixture@example.test \
  EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN=true \
  npm run build:web --workspace=@mintea/app -- --max-workers 1

MINTEA_PRIVACY_WEB_DIST="$PWD/apps/mintea/dist" \
  node --test --test-concurrency=1 tests/publicPrivacyBrowser.test.mjs
```

Reuse an export built with these settings by setting
`MINTEA_PRIVACY_WEB_REVISION` to its full revision. The test reuses the client
configuration, revision, public HTML and asset checks before launching
Chromium. If Playwright Core is installed outside the worktree, set
`MINTEA_PRIVACY_PLAYWRIGHT_CORE` to its package directory. Set
`MINTEA_PRIVACY_CHROMIUM` to an installed headless Chromium executable when
the browser is outside Playwright's default location.

## Release evidence

Repeat the signed-out checks on the approved deployment and verify the
monitored contact, assisted deletion intake and authenticated deletion review.
Check the signed apps and their in-app links against the same policy and
provider settings. Record the build revision, approved operator and contact,
policy version and effective date, material-change process, and reviewer
sign-off for data uses, sharing, security, retention and user rights.
These outcomes require a separate release verification.
[Public URL and store checks](STORE_SUBMISSION.md#public-urls) ·
[Privacy and SDK worksheet](store/privacy-worksheet.md)
