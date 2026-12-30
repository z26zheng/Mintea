// Give focus to the input and Clear button independently. Reserve the
// native border before focus so the caret and controls do not shift.
export const searchControlFocus =
  'web:focus-visible:outline-none web:focus-visible:ring-2 web:focus-visible:ring-inset web:focus-visible:ring-mint-600 dark:web:focus-visible:ring-mint-300 ' +
  'ios:border-2 android:border-2 border-transparent ios:focus:border-mint-600 android:focus:border-mint-600 dark:ios:focus:border-mint-300 dark:android:focus:border-mint-300';

// UIKit insets the editable view by both 2 pt borders. A 48 pt box
// keeps the input itself at 44 pt, including while it has focus.
export const searchInputFocus = `ios:min-h-[48px] android:min-h-[48px] ${searchControlFocus}`;
