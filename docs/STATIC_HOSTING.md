# Optional static hosting packages

Package an approved Mintea production web export for Netlify or Cloudflare
Pages. Use the exact public client settings and full Git revision from the
stamped export. Build in a clean environment using the existing [production
rehearsal](RELEASE.md), the pinned production Supabase client and
`EXPO_PUBLIC_MINTEA_SITE_URL=https://mintea-ai.app`.

```sh
node scripts/package-netlify.mjs apps/mintea/dist /tmp/mintea-netlify-review
node scripts/package-cloudflare-pages.mjs apps/mintea/dist /tmp/mintea-pages-review
```

Choose a new output directory outside the source export. Both commands verify
the revision, entry integrity, public configuration and canonical metadata.
They reject source maps, unrecognized files, links and detected
credential-shaped values. They only read local files and write the package.
Upload only the chosen output directory in an approved static deployment.

Both packages serve Home, Help, Privacy, Terms and Delete account with internal
200 rewrites that preserve the requested URL. The `/auth/confirm` rewrite
must take precedence over the app fallback. It serves the isolated
[confirmation document](AUTH_EMAIL.md#protect-one-time-links) with frame
protection. Keep its HTML and script hashes intact. A preview domain can
verify the response but cannot consume a production confirmation. The SPA shell serves the signed-in
review at `/security/delete-account` and other app routes, including Auth and
bank returns. Netlify rewrites point to actual `.html` files. Its SPA fallback
lets existing assets take precedence and returns 404 for missing asset paths.
Pages uses extensionless rewrite destinations and its built-in SPA fallback,
which can return the shell for a missing asset. Keep the Pages output free of
a top-level `404.html` so that fallback works.

The package applies `Cache-Control: no-store`, `Referrer-Policy: no-referrer`
and `X-Content-Type-Options: nosniff` to static responses. This covers query-bearing
returns to Home and other app routes and gives up immutable asset caching. An
enabled Apple association retains its JSON type. The browser sends account
and card data directly to the approved backend or bank provider. Keep the
host static. Leave forms, functions, traffic analytics, and log exports off
for these flows. Referrer and cache headers do not prevent the hosting
provider from receiving request URLs, including callback queries.

## Hosting limits

- Netlify describes its Free plan as available for commercial projects and
  supports an apex with external DNS. The Free plan has a 300-credit monthly
  hard limit, so a site can pause when the allowance runs out. Check that the
  intended deployment meets the acceptable use policy.
  [Free plan](https://www.netlify.com/blog/introducing-netlify-free-plan/) ·
  [Pricing](https://www.netlify.com/pricing/) ·
  [External DNS](https://docs.netlify.com/manage/domains/configure-domains/configure-external-dns/) ·
  [Acceptable use policy](https://www.netlify.com/legal/acceptable-use-policy/)
- Cloudflare’s Free Services terms restrict processing credit-card information.
  An apex Pages custom domain also requires Cloudflare DNS. Review the terms
  and DNS scope for the intended deployment.
  [Terms](https://www.cloudflare.com/terms/) ·
  [Pages custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/)

## Estimate the monthly traffic budget

Run the estimator on an output directory from either packager. It reads the
local files and never serves or fetches them. The packager remains the check
for approved configuration and revision.

```sh
node scripts/static-traffic.mjs /tmp/mintea-netlify-review --publishes 2 --reserve-credits 30
node scripts/static-traffic.mjs /tmp/mintea-netlify-review --page app --publishes 2 --reserve-credits 30 --visits 1000
```

The default entry is Home. Choose `app` for the signed-in shell or `help`,
`privacy` or `delete-account` for a public document. Set `--publishes` to the
planned monthly production publishes and `--reserve-credits` to the allowance
you want to keep for other sites, background traffic or usage outside the
estimate. Both default to zero. Add `--visits` to model a particular monthly
visit count.

The JSON measures three cases. `entryReferences` adds the selected HTML and
its explicitly linked same-origin assets and CSS references. For Home,
`entryWithLandingAssets` also includes the packaged landing artwork.
`entirePackage` counts every public package file once as a heavier comparison,
including lazy bundles. `_headers` and `_redirects` are host configuration.
Each case reports raw, gzip and Brotli body bytes and budgets one request per
unique file for every modeled visit. The gzip and Brotli figures use local
compression of eligible file types. Actual host compression, browser caching,
responsive variants, JavaScript-chosen assets, repeated URLs and traffic from
bots or probes can change bytes and requests. The estimator excludes off-site
requests and does not execute the app or collect analytics. Use actual billing
summaries to refine the plan when available.

The Netlify Free assumptions dated December 27, 2026 are 300 credits per
month, 15 per production publish, 20 per decimal GB of bandwidth and 2 per
10,000 requests. The estimator deducts publishes and reserved credits before
calculating the largest modeled visit count that fits. It assumes prorated
traffic credits. Recheck the current rates, metering and allowance before
relying on the result. The plan can pause at its hard cap. Commercial and
financial-data eligibility still depend on the intended deployment and plan
terms. [Pricing](https://www.netlify.com/pricing/)

Before cutover, check the actual host for exact public paths, no-JavaScript
Help and deletion documents, app and callback URLs with their query strings
and privacy headers, and the correct asset bodies and content types. Confirm
the canonical domain, Supabase Auth allowlist, bank callbacks and any Apple
association. Verify the live backend release and rehearse Auth and signed-in
deletion on the approved origin with controlled accounts. Treat default
provider hostnames as previews outside the approved return origins.
