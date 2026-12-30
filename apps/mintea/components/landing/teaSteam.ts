// Resolve just the moving air above the tea, independent of display density.
// Two thin, turbulent sheets of vapour disperse as they rise into the light.
export const steamWidth = 176;
export const steamHeight = 96;

const smooth = (t: number) => t * t * (3 - 2 * t);
const fade = (t: number) => smooth(Math.min(1, Math.max(0, t)));

function turbulence() {
  const grain = new Float32Array(128 * 128);
  let seed = 83;
  for (let i = 0; i < grain.length; i++) {
    seed = Math.imul(seed, 1664525) + 1013904223 | 0;
    grain[i] = seed / 2147483648;
  }

  return (x: number, y: number) => {
    const u = Math.floor(x);
    const v = Math.floor(y);
    const left = u & 127;
    const right = (u + 1) & 127;
    const top = (v & 127) * 128;
    const bottom = ((v + 1) & 127) * 128;
    const dx = smooth(x - u);
    const dy = smooth(y - v);
    return (grain[top + left] * (1 - dx) + grain[top + right] * dx) * (1 - dy) +
      (grain[bottom + left] * (1 - dx) + grain[bottom + right] * dx) * dy;
  };
}

export function createSteam(pixels: Uint8ClampedArray) {
  const noise = turbulence();
  const edge = Float32Array.from({ length: steamWidth }, (_, i) =>
    fade(Math.min(i, steamWidth - 1 - i) / 24));
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = 255;
    pixels[i + 1] = 249;
    pixels[i + 2] = 227;
  }

  return (seconds: number) => {
    let alpha = 3;
    for (let row = 0; row < steamHeight; row++) {
      const height = 1 - row / (steamHeight - 1);
      // A little crosswind toward the sun, strongest near the top. Use
      // neighbouring points in the same field so the flow stays continuous.
      const lift = height * 2.2 - seconds * .73;
      const drift = .57 - .19 * height + .07 * Math.sin(lift * 2.1 + seconds * .43) * height;
      const spread = .31 + .16 * height;
      const density = fade(height * 5) * fade((1 - height) * 2);
      for (let column = 0; column < steamWidth; column++, alpha += 4) {
        const x = (column / (steamWidth - 1) - drift) / spread;
        if (Math.abs(x) >= 1) {
          pixels[alpha] = 0;
          continue;
        }
        const eddy = noise(x * 2.7 + seconds * .28, lift);
        const curl = noise(x * 6 + eddy, lift * 2.3 - x);
        const billow = x + .33 * eddy + .1 * curl;
        const fold = Math.abs(billow + .28);
        const trail = Math.abs(billow - .26 + curl * .16);
        const haze = 9 + 48 / (1 + 120 * fold * fold) + 39 / (1 + 220 * trail * trail);
        pixels[alpha] = edge[column] * density * fade((1 - Math.abs(x)) * 1.6) * haze * (1 + .4 * curl);
      }
    }
  };
}
