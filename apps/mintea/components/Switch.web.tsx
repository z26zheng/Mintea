import type { SwitchProps } from 'react-native';

import './switch.web.css';

/** Keep a real checkbox for keyboard, forced-color and assistive technology
 * support. The track and thumb are decorative and share a 48 × 44 target. */
export function Switch({
  accessibilityLabel, accessibilityHint, value, disabled, onValueChange, testID,
  'aria-disabled': locked, 'aria-busy': busy,
}: SwitchProps) {
  return (
    <label className="mintea-switch" data-testid={testID}>
      <input type="checkbox" role="switch" aria-label={accessibilityLabel} checked={Boolean(value)}
        aria-description={accessibilityHint} aria-disabled={locked} aria-busy={busy}
        disabled={disabled} onChange={(event) => {
          // A temporary save lock can retain keyboard focus. Keep the
          // controlled value unchanged until the current request finishes.
          if (!disabled && !locked) onValueChange?.(event.currentTarget.checked);
        }} />
      <span aria-hidden="true" />
    </label>
  );
}
