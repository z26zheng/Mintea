import type { SwitchProps } from 'react-native';

import './switch.web.css';

/** Keep a real checkbox for keyboard, forced-color and assistive technology
 * support. The track and thumb are decorative and share a 48 × 44 target. */
export function Switch({ accessibilityLabel, value, disabled, onValueChange, testID }: SwitchProps) {
  return (
    <label className="mintea-switch" data-testid={testID}>
      <input type="checkbox" role="switch" aria-label={accessibilityLabel} checked={Boolean(value)}
        disabled={disabled} onChange={(event) => onValueChange?.(event.currentTarget.checked)} />
      <span aria-hidden="true" />
    </label>
  );
}
