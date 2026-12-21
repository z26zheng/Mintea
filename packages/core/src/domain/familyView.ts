export type FinancialView = 'family' | 'my';

export const DEFAULT_FINANCIAL_VIEW: FinancialView = 'my';

export const financialViewLabel = (view: FinancialView): string =>
  view === 'family' ? 'Family' : 'My';
