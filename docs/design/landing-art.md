# Ritual artwork and type

The [approved mint tea still life](../../apps/mintea/public/static/landing/ritual-mint-tea-v1.webp)
is one 1672 × 941 WebP shared by the website, iOS and Android. The built-in
image generator created the overhead photograph. The final edit replaced
the matcha with a golden infusion and a floating sprig of spearmint.
The cup is centered near 88% across and 22% down the frame. Keep the sprig
visible when cropping to portrait. The original scene has no embedded
text, device or financial information.

The web phone is rendered from HTML and SVG with fictional figures. The
detailed chart retains its own inspection controls. Native builds overlay
a tappable account card so people can open the sample on their own phone.
The background stays decorative in every client.

The still has an immutable URL. If the art changes, version the filename,
run `node scripts/landing-webp.mjs --print`, update the release pins and
export fixtures, then run `node scripts/landing-webp.mjs` with dwebp.

## Shared links

The [link preview](../../apps/mintea/public/og.png) is a 1200 × 630
capture of the light welcome page with the sample phone on **Today**.
To refresh it, apply [the capture stylesheet](ritual-share.css) after
the landing styles in a local demo export only. Choose Light, use a
1200 × 630 viewport with a device scale of one and wait for the image
and both fonts. Capture the viewport as PNG. Keep personal accounts and
interactive navigation out of the image. Update the alternative text in
`scripts/inject-web-metadata.mjs` if the message or composition changes.

## Type

Manrope and Instrument Serif are bundled under the SIL Open Font License
1.1. Web uses the Latin variable Manrope and italic Instrument Serif WOFF2
files [served by Mintea](../../apps/mintea/public/assets/ritual/).
Native builds embed Manrope SemiBold and Instrument Serif Italic through
the Expo Font configuration. The TTFs come from `@expo-google-fonts/manrope`
0.4.3 and `@expo-google-fonts/instrument-serif` 0.4.1. Native font names
match the filenames and PostScript names. Rebuild native projects when
changing these files.

The [copyrights and full license](../../apps/mintea/public/assets/ritual/font_licenses.json)
ship alongside the web fonts and as a standalone file in both app packages.
The notices include the Manrope distribution's 2018 copyright and the 2019
copyright in the embedded typeface.
