import { useRef, useState } from 'react';

import { RequireAuth } from '../../components/RequireAuth';
import { ManualAccountForm } from '../../components/accounts/ManualAccountForm';
import { useAuth } from '../../lib/auth';

export default function NewAccountRoute() {
  const { sessionScope } = useAuth();
  const currentSessionScope = useRef(sessionScope);
  currentSessionScope.current = sessionScope;
  const [scene, setScene] = useState(() => ({ scope: sessionScope, revision: 0 }));
  if (scene.scope !== sessionScope) {
    setScene({ scope: sessionScope, revision: scene.revision + 1 });
    return null;
  }
  return <RequireAuth><ManualAccountForm key={scene.revision} currentSessionScope={currentSessionScope} /></RequireAuth>;
}
