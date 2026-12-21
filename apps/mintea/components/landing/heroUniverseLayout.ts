export const HERO_CAMERA_VERTICAL_FOV = 35;
export const HERO_OUTER_RING_RADIUS = 3.16;

export type HeroUniverseLayout = {
  cameraTravel: number;
  cameraZ: number;
  compact: boolean;
  constrained: boolean;
  mobile: boolean;
  particleCount: number;
  scale: number;
  targetX: number;
  targetY: number;
  visibleCards: number;
  visibleRings: number;
};

/**
 * Keep the hero composition inside the viewport, including tall desktop
 * panels that are wide in pixels but narrow in aspect ratio.
 */
export function heroUniverseLayout(
  viewportWidth: number,
  viewportHeight: number,
  progress: number,
): HeroUniverseLayout {
  const width = Math.max(viewportWidth, 1);
  const height = Math.max(viewportHeight, 1);
  const aspect = width / height;
  const mobile = width < 560;
  const compact = width <= 820;
  const tall = aspect <= 4 / 3;
  const constrained = compact || tall;

  const targetX = mobile
    ? 1.12
    : compact
      ? 1
      : tall
        ? 1.25
        : progress < 0.24
          ? 1.7
          : progress < 0.5
            ? -1.55
            : progress < 0.75
              ? 1.35
              : 0;
  const targetY = mobile
    ? -0.92
    : compact
      ? -0.68
      : tall
        ? -0.4
        : progress < 0.25
          ? 0.05
          : progress < 0.75
            ? 0.12
            : -0.05;

  return {
    cameraTravel: constrained ? 0.25 : 0.65,
    cameraZ: mobile ? 9.8 : compact ? 9.4 : tall ? 9.3 : 8.2,
    compact,
    constrained,
    mobile,
    particleCount: mobile ? 120 : constrained ? 180 : 240,
    scale: mobile ? 0.64 : constrained ? 0.72 : 1,
    targetX,
    targetY,
    visibleCards: mobile ? 2 : constrained ? 4 : 7,
    visibleRings: mobile ? 2 : 3,
  };
}
