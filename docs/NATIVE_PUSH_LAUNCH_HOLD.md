# Native phone notifications release hold

The candidate pauses new Mintea push enrollment and dispatch. Existing Alerts,
optional email settings, and the local demo retain their current paths. The
app does not prompt for permission, request an Expo token, reserve or renew a
device, make a delivery lookup from a notification tap, or activate an old
pending registration. An existing binding can be removed from Settings. The
device can retry a proof-based removal after reconnecting or signing out.

The app's [release setting](../apps/mintea/lib/nativePushRelease.ts) takes
precedence over an old embedded project ID. On the replacement
[dispatch worker](../supabase/functions/native-push-dispatch/index.ts), an
authorized dry-run returns `held: true` without reading the database. Send and
provider receipt requests return the held response before work starts. The
unauthenticated revision probe remains available. Use a separate operator
inventory to count existing registrations.

## Verify the release boundary

1. In the approved environment, verify that `native_push_projects` has no
   enabled rows. [Publication checks](../scripts/release/launch-scope.mjs)
   enforce this before replacing workers and in the final revision write.
   An older installed app can call the authenticated reserve,
   activate and renew RPCs directly when an enabled project and valid account
   access are present. Use the existing project disable control and retain the
   proof-based revocation path for previous devices.
2. Deploy the held worker to every serving region and verify its revision.
   Drain old dispatch jobs and account for requests already handed off to
   Expo, APNs or FCM. Stop scheduled send and provider receipt requests while
   delivery is held. Handle any approved device and delivery cleanup separately
   through the existing privileged procedures. Keep the independent app
   revocation path working.
3. Keep `EXPO_PUBLIC_MINTEA_NATIVE_PUSH` and `MINTEA_NATIVE_PUSH_ENABLED` off
   in the approved build and worker settings. Inspect the exact signed packages
   for push setup, platform entitlements and SDK auto-initialization. Avoid
   attaching FCM or APNs credentials for the held candidate. The app test proves
   the Mintea enrollment path stays closed even if an old manifest contains a
   project marker. Native packaging and already-installed binaries require their
   own evidence.
4. On signed iOS and Android test devices, start with both a fresh install and
   an existing fictional binding. Check Settings, normal sign-in, background
   and foreground, account switching, offline sign-out and reconnection. Verify
   there is no new permission prompt, provider token request, device reservation
   or dispatch. Then confirm turn-off and retry work and that Alerts opens in
   the normal signed-in app. Open the local demo signed out.

## Inspect a future approved lock-screen test

The provider payload uses the title **Mintea** and the body **Open Mintea to
check your alerts.** It passes one opaque delivery ID in the data payload for
the later authenticated lookup. Keep balances, names, email or phone addresses,
institutions, Family roles, alert categories and action links out of the
visible notification and data payload. Verify the actual OS lock-screen preview
in both platform privacy settings with fictional alerts. The normal in-app
alert can show details after account and device checks.
[Payload implementation](../supabase/functions/_shared/expoPush.ts)

## Local checks

```sh
node --experimental-strip-types --test --test-concurrency=1 \
  tests/nativePush.test.mjs tests/nativePushRouting.test.mjs tests/demoRoutes.test.mjs
deno test --cached-only --no-lock --node-modules-dir=none \
  supabase/functions/native-push-dispatch/hold_test.ts \
  supabase/functions/_shared/servicePreflight_test.ts
```
