import { createContext, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { FinancialView } from '@mintea/core';

type FamilyViewState = {
  view: FinancialView;
  setView: (view: FinancialView) => void;
};

const FamilyViewContext = createContext<FamilyViewState | null>(null);

export function FamilyViewProvider({ children }: { children: ReactNode }) {
  const [view, setView] = useState<FinancialView>('my');
  const value = useMemo(() => ({ view, setView }), [view]);
  return (
    <FamilyViewContext.Provider value={value}>
      {children}
    </FamilyViewContext.Provider>
  );
}

export function useFamilyView(): FamilyViewState {
  const value = useContext(FamilyViewContext);
  if (!value) throw new Error('useFamilyView must be used inside FamilyViewProvider');
  return value;
}
