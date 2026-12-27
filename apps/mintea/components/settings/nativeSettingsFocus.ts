import type { ScrollView, Text, View } from 'react-native';

/** Keep the signed-in identity above its actions when opening Profile. */
export function focusNativeSetting(
  destination: View | Text,
  panel: ScrollView,
  content: View,
  identityCard: View | null,
  current: () => boolean,
  announce: () => void,
) {
  destination.measureLayout(content, (_x, y) => {
    if (!current()) return;
    function reveal(offset: number) {
      if (!current()) return;
      panel.scrollTo({ y: Math.max(0, offset), animated: false });
      announce();
    }
    // Other settings may be deep in the list and open an editor below them.
    const viewport = identityCard && panel.getNativeScrollRef();
    if (!viewport || !identityCard) return reveal(y - 8);
    identityCard.measureLayout(content, (_x, top, _width, height) => {
      if (!current()) return;
      viewport.measureInWindow((_left, _top, _width, available) => {
        // Only scroll as far as the bottom of the card requires. For a card
        // taller than the viewport, keep the focused action reachable.
        reveal(Math.min(y - 8, top + height + 8 - available));
      });
    }, () => reveal(y - 8));
  }, () => {
    if (current()) announce();
  });
}
