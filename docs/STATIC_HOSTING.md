# Cloudflare Pages static package

Package an approved Mintea production web export for Cloudflare Pages without
rebuilding it. Use the same public client settings and full Git revision that
were used to produce the stamped export. Build with a clean environment using
the existing [production rehearsal](RELEASE.md). Use the pinned production
Supabase client and `EXPO_PUBLIC_MINTEA_SITE_URL=https://mintea-ai.app`.

```sh
node scripts/package-cloudflare-pages.mjs apps/mintea/dist /tmp/mintea-pages-review
```

Choose a new output directory outside the source export. The package verifies
the revision, app entry integrity, public configuration and canonical
metadata. It rejects source maps, unrecognized files, links and detected
credential-shaped values. This check supplements building in an environment
that contains only the intended public inputs. The packaging command reads
local files and creates the output directory.

The generated `_redirects` serves Home, Help, Privacy and Delete account
through internal 200 rewrites to the generated documents. Pages' static SPA
fallback serves the Expo shell at deeper app routes, including Auth, Family,
bank returns and the signed-in deletion review. The package relies on the
default Pages fallback, so keep the output static and omit a top-level
`404.html`. Pages can return the shell for a missing asset where Vercel would
return 404. Upload the full package and check the JavaScript, stylesheet and
receipt viewer asset responses.

The generated `_headers` applies `Cache-Control: no-store`,
`Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff` to static
responses. This protects legacy Home returns that carry a query string. It
also gives up immutable asset caching. An enabled Apple association retains
its JSON type.

Before an approved cutover, verify that Pages serves the exact public paths,
including the no-JavaScript help and deletion documents, and that nested app
and query-bearing return paths retain their address and privacy headers.
Confirm the canonical domain, Supabase Auth return rules, enabled bank
callbacks, and any Apple association on the deployed host. Use a controlled
session on the approved origin for the Auth and deletion rehearsal. Treat the
default Pages hostname as a preview while it sits outside the approved return
origins. The offline package check covers artifact contents. Host routing,
delivery, the live backend release, and eligibility under the intended
commercial hosting plan require separate verification.
