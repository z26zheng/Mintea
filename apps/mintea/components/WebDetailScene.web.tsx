import { useEffect, useState, type PropsWithChildren } from 'react';
import { useIsFocused } from 'expo-router';

import { webDestinationTitle } from './WebDestinationTitle';
import './webDetailScene.css';

export function WebDetailScene({ children, route }: PropsWithChildren<{ route: string }>) {
  const focused = useIsFocused();
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    if (!focused) {
      setWaiting(false);
      return;
    }
    const timer = setTimeout(() => setWaiting(true), 120);
    return () => clearTimeout(timer);
  }, [focused]);

  // Expo Router renders null from its own Suspense boundary while a production
  // route chunk loads. CSS shows the status only while that scene has no content.
  return (
    <div className="mintea-detail-scene">
      {children}
      {focused ? (
        <div className="mintea-detail-loading" role="status">
          {waiting ? <div>
            <span>{webDestinationTitle(route) ?? 'Mintea'}</span>
            <span>Opening page…</span>
          </div> : null}
        </div>
      ) : null}
    </div>
  );
}
