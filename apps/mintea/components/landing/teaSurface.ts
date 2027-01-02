// Coordinates in the 1672 × 941 photograph. Project a circular wave on
// the plane of the liquid, then hide it behind the glass and mint.
export const teaSurface = { x: 1120, y: 318, radius: 259, aspect: .445 };
export const impact = { x: 1232, y: 303 };

// The rolled lip is wider than the liquid. Keep a reflection near the
// handle on the last visible facet instead of letting it leave the glass.
export function rimAngle(u: number) {
  const x = (u * 2 - 1) * teaSurface.radius / 293;
  return Math.acos(Math.max(-.97, Math.min(.97, x)));
}

export function contactPoint(u?: number, v?: number) {
  if (u === undefined || v === undefined) return impact;
  const x = u * 2 - 1;
  const y = v * 2 - 1;
  // Keep the first crest inside the meniscus even for taps near the rim.
  const distance = Math.min(1, .87 / Math.hypot(x, y)) * teaSurface.radius;
  return { x: teaSurface.x + distance * x, y: teaSurface.y + distance * y * teaSurface.aspect };
}

export function rippleAt(seconds: number, ring: number) {
  const age = seconds - ring * .18;
  if (age <= 0 || age >= 1.85) return null;
  const progress = age / 1.85;
  return {
    radius: 4 + 353 * progress * (1.45 - .45 * progress),
    strength: Math.min(1, age * 14) * (1 - progress) ** 2 * (1 - .22 * ring),
  };
}

// Evaluate the wave where it meets one rib of the glass. Distances are on
// the physical plane of the tea, before the perspective foreshortening.
export function rimLight(point: { x: number; y: number }, age: number, angle: number) {
  const wave = rippleAt(age, 0);
  if (!wave) return 0;
  const dx = teaSurface.x + teaSurface.radius * Math.cos(angle) - point.x;
  const dy = (teaSurface.y - point.y) / teaSurface.aspect + teaSurface.radius * Math.sin(angle);
  const distance = Math.hypot(dx, dy);
  const offset = (wave.radius - distance) / 28;
  return Math.sqrt(wave.strength) * Math.exp(-offset * offset);
}

// Integrated under constant gravity. The rebound leaves the water with
// only a small fraction of the incident energy.
export function dropAt(seconds: number) {
  if (seconds < -.84 || seconds >= .31) return null;
  const velocity = seconds <= 0 ? 0 : 320;
  return {
    x: impact.x + seconds * 14,
    y: impact.y - 9 + velocity * seconds * (seconds / .31 - 1) +
      (seconds < 0 ? 470 * (seconds * seconds + 1.68 * seconds) : 0),
    radius: seconds <= 0 ? 9 : 4.5 * (1 - seconds),
  };
}
