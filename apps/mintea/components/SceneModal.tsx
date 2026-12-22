import { useLayoutEffect, useState } from 'react';
import { Modal, type ModalProps } from 'react-native';

/**
 * A dialog lives outside its screen, in a portal on web or a separate
 * window on native. Activity can render a hidden screen without running
 * its effects. In particular, React Native Web can create a transparent
 * portal on that render which then intercepts the recovery button.
 *
 * Only attach the window while the scene's layout effects are connected.
 * Closing normally still goes through Modal, including its dismissal
 * callbacks. Suspending leaves the owning editor and its draft mounted.
 */
export function SceneModal(props: ModalProps) {
  const [connected, setConnected] = useState(false);
  useLayoutEffect(() => {
    setConnected(true);
    return () => { setConnected(false); };
  }, []);
  return connected ? <Modal {...props} /> : null;
}
