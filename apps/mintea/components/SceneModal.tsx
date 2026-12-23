import { useLayoutEffect, useState } from 'react';
import { Modal, type ModalProps } from 'react-native';

import { useMotionAllowed } from '../lib/useMotionAllowed';

function AttachedModal({ animationType = 'none', ...props }: ModalProps) {
  const visible = props.visible ?? true;
  // A picker can request an instant close and stay mounted for its next opening.
  const motionAllowed = useMotionAllowed(true, true);
  const preferred = motionAllowed ? animationType : 'none';
  const [transition, setTransition] = useState(() => ({ visible, animationType: preferred }));
  // React Native Web completes animated transitions on animationend. Changing
  // the animation prop in flight can suppress that event or repeat onShow.
  const current = transition.visible === visible ? transition : { visible, animationType: preferred };
  if (current !== transition) setTransition(current);
  return <Modal {...props} animationType={current.animationType} />;
}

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
  return connected ? <AttachedModal {...props} /> : null;
}
