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

## Closing scene

The web page ends with [a glass cup on dark green stone](../../apps/mintea/public/static/landing/tea-still-v2.webp).
The [smaller image](../../apps/mintea/public/static/landing/tea-still-small-v2.webp)
has the same framing for data saving and low-density screens. Both came
from one built-in image generation, encoded as WebP with metadata removed.
The 1672 × 941 version uses quality 87 and the 896 × 504 version uses 74.
Neither image contains steam. The web renderer draws the rising vapour,
light and ripples over the same crop in a transparent canvas. Keep the
liquid centred at (1120, 318) in the larger image. If the glass moves,
check the tea surface, mask around the mint, highlight path and button
against both pictures at desktop and phone sizes.

<details>
<summary>Closing photograph prompt</summary>

```text
Use case: photorealistic-natural
Asset type: widescreen 16:9 luxury editorial photograph, the closing shot of a mint tea ritual. A single photograph only, NO words, layout, logo or watermark.
An exquisite fine fluted transparent glass teacup with a delicate clear loop handle on the right and a barely-there fine gold edge, filled with glowing, translucent honey-gold mint tea. It sits naturally on a matching thin fluted clear glass saucer on a richly textured midnight forest-green stone table. A tiny sprig of fresh spearmint with three beautifully veined small sunlit green leaves floats almost flat on the tea, slightly left of the centre of the liquid. The clear golden surface is visible all around it. Real optical refraction through the tea, sharp glints on the rolled edge of the glass, a lovely fan of golden caustics through the ribbed glass across the table toward bottom right. A quiet moment of light. A single diagonal shaft of late-afternoon sun from upper left grazes the cup. Soft, dappled botanical shadows. Very dark green shaded negative space, rich cinematic contrast, natural grain and tactile detail. No other props or objects.
Composition is critical. Elevated 46 degree oblique camera with 85mm lens, showing the large oval opening of the cup and all of its side. Place the centre of the cup at 72% of the frame width from the left, saucer centered slightly below mid-height. Whole saucer visible with breathing room all around, fills roughly 40% of frame WIDTH. Left 45% of the image is just dark forest green shadowy stone, inviting and almost black. No horizon. No visible steam or splashes, we will animate the steam separately. No humans, no teabags, no spoons, no lemons, no ice, no illustrations or CGI. Restrained, sumptuous and real. High-end print campaign, beautifully photographed glass and sunlight.
```

</details>

## Release checks

The stills have immutable URLs. If the art changes, version the filename,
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
