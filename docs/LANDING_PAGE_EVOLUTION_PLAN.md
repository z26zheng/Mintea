# Mintea Landing Page Evolution Plan

Updated December 21, 2026 · [Product review](PRODUCT_REVIEW.md)

## Current implementation

The local homepage puts sign-in, free signup and a working demo on the first screen.
The preceding July release remains the production baseline. The demo at
`/preview` uses fictional balances, purchases, scheduled bills and savings goals
dated June 20, 2026. It has no bank or data-writing actions. Changes are held in
memory until the preview is closed or reset.

- The hero uses a light background, a short headline and an interactive chart.
  Its period control and the demo read the same [sample household](../apps/mintea/lib/sample.ts).
- **Features** lets a visitor put the Cove Market purchase into Groceries,
  mark a sample bill paid or change a monthly contribution. The three budget
  rows add up to all seven plans. The trip estimate leads with months to go.
  Only the fixed fictional choices are accepted through a demo link.
- **How it works** illustrates a checking balance, a receipt and the net
  cash flow. Each illustration links to the corresponding activity in the
  fictional household. The drawings use CSS and SVG with sample values.
  The call to action and description remain readable without motion.
- The closing tea scene stays inside its panel. Small screens and people who
  prefer reduced motion receive the poster. The page scrolls normally and
  does not require a timed sequence to read it.
- The homepage describes manual entry and bank linking separately and says
  exactly what a bill reminder does. No fictional testimonial, bank-coverage
  figure, plan purchase, or store link is used.

### Verification and next steps

The development build was reviewed in Chrome using synthetic data on desktop
and phone layouts. The 320px signup link opened account creation. Assigning the
$86.42 sample purchase reduced planned room by $86.42 while net cash flow stayed
the same. Editing the limit, changing savings dates, recording a bill paid and
resetting the demo were exercised in independent sample sessions.

A second Chrome session combined all three homepage actions. The preview
showed $781.90 left, skipped the paid $14.99 subscription and projected
two months for an $800 contribution. Reset restored $868.32, the bill
and four months. Refresh kept the original sample. A fresh visit to
`/#how` now opens the tour after the session check, and Tab reaches the
first illustration.

Before release, repeat the [review checklist](PRODUCT_REVIEW.md) on a deployed
build, measure cold-load performance, and have first-time users explain what
will be shared before inviting a partner. Only publish testimonials, supported
institutions, privacy commitments and app-store links after verification.

### Web startup and page recovery

Production web builds request the selected page on demand. The closing
animation can load its rendering library when it approaches the viewport.
Check signed-out home, the resettable preview and a direct private link.
A failed initial script leaves a visible reload path. If one page fails
later, other tabs retain their mounted forms until a full reload.

In two local production-format exports, JavaScript referenced by
`index.html` fell from 5,457,630 bytes at `8e743a2` to 3,049,154 at
`2bb5b09`. Compressing each file with gzip level 6 gave totals of
1,415,592 and 808,119 bytes respectively. The latter build has 48 deferred
files. These measurements exclude additional page downloads, images, fonts
and styles. Measure the full visit on a throttled connection after staging.

### Native handoff

The [mobile sample](../apps/mintea/app/preview.native.tsx) uses the same
fictional household. Its welcome screen offers a hands-on preview, sign-in
and free signup. The web tour can put sample choices in the preview URL.
The native sample starts from the original figures and keeps edits in memory.
Test reset, leaving for sign-in and large-text task navigation separately
on each mobile platform.

### Preview without a backend

When the app has no client configuration, the welcome screen offers the
sample household directly. Private routes return to welcome. Expo
development builds also include setup help. In the production web bundle,
opening a private link, entering the demo, changing a category, exiting and
starting again restored the original fictional balance and budget.

### Artwork

The [glass mint panel](../apps/mintea/public/static/landing/glass-mint-v1.webp)
was generated with the built-in imagegen tool and encoded for web delivery.
Its card, chart, text and controls are rendered by the application. The
original prompt is preserved in [the asset notes](design/landing-art.md).

## July 2026 release history


- **PR #17:** cinematic animated landing page and responsive WebGL/scroll
  experience.
- **PR #18:** Mintea-specific brand story, campaign language, tea ritual, and
  production metadata.
- **PR #19:** public `/` for signed-in and signed-out visitors, authenticated
  `/dashboard`, session-aware CTAs, and a clean first paint without stacked
  animation scenes.
- **July release baseline:** merged `main` commit `9b946d2`.
