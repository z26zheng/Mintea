/** React Native Web handles Enter for button and choice Pressables.
 * A link needs a real href. Space activates buttons but skips choices. Listen after component handlers, including those inside portals.
 * Do not intercept actual form controls or Space typed in an editable region.
 */
export function activateChoiceWithSpace(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
      event.shiftKey || (event.key !== ' ' && event.key !== 'Spacebar')) return;
  const target = event.target as HTMLElement | null;
  if (!target || target.ownerDocument?.activeElement !== target ||
      (target.tagName !== 'DIV' && target.tagName !== 'SPAN') || target.isContentEditable ||
      target.closest('[disabled], [inert], [aria-disabled="true"], [aria-hidden="true"]')) return;
  const role = target.getAttribute('role');
  if (role !== 'radio' && role !== 'checkbox' && role !== 'switch') return;
  event.preventDefault();
  if (!event.repeat) target.click();
}

type GroupKeyEvent = {
  key: string;
  currentTarget: HTMLElement;
  target: EventTarget | null;
  defaultPrevented: boolean;
  nativeEvent: KeyboardEvent;
  preventDefault: () => void;
};

/** Radios apply their choice immediately. A picker only moves focus
 * until the reader confirms with Return or Space. */
export function moveInlineRadio(event: GroupKeyEvent) {
  moveChoice(event, 'radio');
}

export function movePickerFocus(event: GroupKeyEvent) {
  moveChoice(event, 'button');
}

export function movePickerRadioFocus(event: GroupKeyEvent) {
  moveChoice(event, 'radio', false);
}

function moveChoice(event: GroupKeyEvent, role: 'radio' | 'button', apply = role === 'radio') {
  const { key, currentTarget: group, nativeEvent } = event;
  if (event.defaultPrevented || nativeEvent.isComposing || nativeEvent.altKey ||
      nativeEvent.ctrlKey || nativeEvent.metaKey || nativeEvent.shiftKey) return;
  const step = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : key === 'ArrowRight' || key === 'ArrowDown' ? 1 : 0;
  if (!step && key !== 'Home' && key !== 'End') return;
  const parentRole = role === 'radio' ? 'radiogroup' : 'group';
  const choices = Array.from(group.querySelectorAll<HTMLElement>(`[role="${role}"]`)).filter((item) =>
    item.closest(`[role="${parentRole}"]`) === group &&
    !item.closest('[disabled], [inert], [aria-disabled="true"], [aria-hidden="true"]'));
  const index = choices.findIndex((item) => item === event.target);
  if (index < 0) return;
  event.preventDefault();
  const next = key === 'Home' ? 0 : key === 'End' ? choices.length - 1 : (index + step + choices.length) % choices.length;
  const target = choices[next]!;
  target.focus();
  if (apply && target.getAttribute('aria-checked') !== 'true') target.click();
}
