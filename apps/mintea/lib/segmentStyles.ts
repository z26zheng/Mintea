// Keep selection distinguishable from a pointer hovering over a second option.
// Switch the high-contrast pair together. Only the hover fill needs a transition.
const control = 'ios:min-h-[44px] ios:min-w-[44px] android:min-h-[48px] android:min-w-[48px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset';
const selectedSurface = `${control} bg-mint-800 dark:bg-mint-200 shadow-sm focus-visible:ring-mint-200 dark:focus-visible:ring-mint-800`;
const restingSurface = `${control} hover:bg-white/70 active:bg-white dark:hover:bg-ink-700/70 dark:active:bg-ink-700 focus-visible:ring-mint-700 dark:focus-visible:ring-mint-300 web:motion-safe:transition-colors web:motion-safe:duration-150`;

export function segmentSurface(selected: boolean) {
  return selected ? selectedSurface : restingSurface;
}

export function segmentLabel(selected: boolean) {
  return selected ? 'text-white dark:text-mint-950' : 'text-ink-600 dark:text-ink-300';
}

// Freestanding choices need an outline because there is no segmented
// track behind them. Allow names to wrap at narrow widths.
export function choicePill(selected: boolean) {
  const outline = selected ? 'border-transparent' : 'border-field-outline bg-white dark:bg-ink-900';
  return `min-h-11 min-w-11 max-w-full flex-row items-center justify-center rounded-full border py-2 ${outline} ${segmentSurface(selected)}`;
}
