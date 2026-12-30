/**
 * Maps Plaid's Personal Finance Category taxonomy onto the default Mintea
 * category tree seeded at signup.
 *
 * Prefer stable keys for system categories and unique names for other
 * categories. The transaction writer applies any saved user choices.
 */

const DETAILED: Record<string, string> = {
  // Income
  INCOME_WAGES: 'Paycheck',
  INCOME_DIVIDENDS: 'Dividends',
  INCOME_INTEREST_EARNED: 'Interest',
  INCOME_RETIREMENT_PENSION: 'Other Income',
  INCOME_TAX_REFUND: 'Other Income',
  INCOME_UNEMPLOYMENT: 'Other Income',
  INCOME_OTHER_INCOME: 'Other Income',

  // Transfers
  TRANSFER_IN_INVESTMENT_AND_RETIREMENT_FUNDS: 'Investments',
  TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS: 'Investments',

  // Loans
  LOAN_PAYMENTS_CAR_PAYMENT: 'Auto Payment',
  LOAN_PAYMENTS_MORTGAGE_PAYMENT: 'Mortgage',
  LOAN_PAYMENTS_PERSONAL_LOAN_PAYMENT: 'Loan Repayment',
  LOAN_PAYMENTS_STUDENT_LOAN_PAYMENT: 'Loan Repayment',
  LOAN_PAYMENTS_OTHER_PAYMENT: 'Loan Repayment',

  // Entertainment
  ENTERTAINMENT_TV_AND_MOVIES: 'Movies',
  ENTERTAINMENT_MUSIC_AND_AUDIO: 'Music',
  ENTERTAINMENT_VIDEO_GAMES: 'Games',
  ENTERTAINMENT_CASINOS_AND_GAMBLING: 'Events',
  ENTERTAINMENT_SPORTING_EVENTS_AMUSEMENT_PARKS_AND_MUSEUMS: 'Events',
  ENTERTAINMENT_OTHER_ENTERTAINMENT: 'Events',

  // Food & drink
  FOOD_AND_DRINK_GROCERIES: 'Groceries',
  FOOD_AND_DRINK_RESTAURANT: 'Restaurants',
  FOOD_AND_DRINK_FAST_FOOD: 'Restaurants',
  FOOD_AND_DRINK_VENDING_MACHINES: 'Restaurants',
  FOOD_AND_DRINK_COFFEE: 'Coffee Shops',
  FOOD_AND_DRINK_BEER_WINE_AND_LIQUOR: 'Alcohol & Bars',
  FOOD_AND_DRINK_OTHER_FOOD_AND_DRINK: 'Restaurants',

  // General merchandise
  GENERAL_MERCHANDISE_CLOTHING_AND_ACCESSORIES: 'Clothing',
  GENERAL_MERCHANDISE_ELECTRONICS: 'Electronics',
  GENERAL_MERCHANDISE_GIFTS_AND_NOVELTIES: 'Gifts',
  GENERAL_MERCHANDISE_PET_SUPPLIES: 'Pets',
  GENERAL_MERCHANDISE_SPORTING_GOODS: 'Hobbies',
  GENERAL_MERCHANDISE_BOOKSTORES_AND_NEWSSTANDS: 'Hobbies',
  GENERAL_MERCHANDISE_CONVENIENCE_STORES: 'Groceries',
  GENERAL_MERCHANDISE_SUPERSTORES: 'Groceries',

  // Home
  HOME_IMPROVEMENT_FURNITURE: 'Home & Garden',
  HOME_IMPROVEMENT_HARDWARE: 'Home Improvement',
  HOME_IMPROVEMENT_REPAIR_AND_MAINTENANCE: 'Home Improvement',
  HOME_IMPROVEMENT_SECURITY: 'Home Improvement',
  HOME_IMPROVEMENT_OTHER_HOME_IMPROVEMENT: 'Home Improvement',

  // Use a specific, unambiguous match. Generic medical or an unavailable
  // household label (including Pets) does not identify a doctor visit.
  MEDICAL_PRIMARY_CARE: 'Doctor',
  MEDICAL_DENTAL_CARE: 'Dentist',
  MEDICAL_PHARMACIES_AND_SUPPLEMENTS: 'Pharmacy',
  MEDICAL_VETERINARY_SERVICES: 'Pets',

  // Personal care
  PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS: 'Fitness',
  PERSONAL_CARE_HAIR_AND_BEAUTY: 'Personal Care',
  PERSONAL_CARE_LAUNDRY_AND_DRY_CLEANING: 'Personal Care',
  PERSONAL_CARE_OTHER_PERSONAL_CARE: 'Personal Care',

  // Services
  GENERAL_SERVICES_CHILDCARE: 'Childcare',
  GENERAL_SERVICES_EDUCATION: 'Education',
  GENERAL_SERVICES_AUTOMOTIVE: 'Auto Maintenance',
  GENERAL_SERVICES_ACCOUNTING_AND_FINANCIAL_PLANNING: 'Financial Fees',

  // Government & non-profit
  GOVERNMENT_AND_NON_PROFIT_DONATIONS: 'Charity',
  GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT: 'Taxes',
  GOVERNMENT_AND_NON_PROFIT_GOVERNMENT_DEPARTMENTS_AND_AGENCIES: 'Taxes',

  // Transportation
  TRANSPORTATION_GAS: 'Gas',
  TRANSPORTATION_PARKING: 'Parking',
  TRANSPORTATION_TOLLS: 'Parking',
  TRANSPORTATION_PUBLIC_TRANSIT: 'Public Transit',
  TRANSPORTATION_BIKES_AND_SCOOTERS: 'Public Transit',
  TRANSPORTATION_TAXIS_AND_RIDE_SHARES: 'Rideshare',

  // Travel
  TRAVEL_FLIGHTS: 'Flights',
  TRAVEL_LODGING: 'Hotels',
  TRAVEL_RENTAL_CARS: 'Vacation',
  TRAVEL_OTHER_TRAVEL: 'Vacation',

  // Rent & utilities
  RENT_AND_UTILITIES_RENT: 'Rent',
  RENT_AND_UTILITIES_GAS_AND_ELECTRICITY: 'Electric',
  RENT_AND_UTILITIES_WATER: 'Gas & Water',
  RENT_AND_UTILITIES_INTERNET_AND_CABLE: 'Internet & Cable',
  RENT_AND_UTILITIES_TELEPHONE: 'Phone',
  RENT_AND_UTILITIES_SEWAGE_AND_WASTE_MANAGEMENT: 'Trash',
  RENT_AND_UTILITIES_OTHER_UTILITIES: 'Gas & Water',
};

const PRIMARY: Record<string, string> = {
  INCOME: 'Other Income',
  LOAN_PAYMENTS: 'Loan Repayment',
  BANK_FEES: 'Financial Fees',
  ENTERTAINMENT: 'Events',
  FOOD_AND_DRINK: 'Restaurants',
  GENERAL_MERCHANDISE: 'Miscellaneous',
  HOME_IMPROVEMENT: 'Home Improvement',
  PERSONAL_CARE: 'Personal Care',
  GENERAL_SERVICES: 'Miscellaneous',
  GOVERNMENT_AND_NON_PROFIT: 'Taxes',
  TRANSPORTATION: 'Public Transit',
  TRAVEL: 'Vacation',
  RENT_AND_UTILITIES: 'Gas & Water',
};

type ProviderCategory = { primary: string; detailed: string; confidence_level?: string };

// Categorization uses the provider response in memory. Only the movement
// and card-payment signals are needed by later ledger comparisons. Never
// spread the provider object here, as future fields can contain more detail.
export function ledgerCategoryEvidence(category: ProviderCategory | null) {
  if (!category) return null;
  const { primary, detailed, confidence_level } = category;
  const movement = primary === 'TRANSFER_IN' || primary === 'TRANSFER_OUT' || primary === 'LOAN_PAYMENTS';
  if (detailed !== 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT') return movement ? { primary } : null;

  // The card matcher treats missing confidence differently from low or
  // unknown confidence. An unrecognized value must not strengthen a match.
  const confidence = confidence_level == null || confidence_level === ''
    ? undefined
    : ['VERY_HIGH', 'HIGH', 'MEDIUM', 'LOW', 'VERY_LOW', 'UNKNOWN'].includes(confidence_level)
    ? confidence_level
    : 'UNKNOWN';
  return {
    ...(movement ? { primary } : {}),
    detailed,
    ...(confidence ? { confidence_level: confidence } : {}),
  };
}

export type CategoryLookup = {
  byName: Map<string, string | null>;
  bySystemKey: Map<string, string>;
};

export function buildCategoryLookup(
  categories: Array<{ id: string; name: string; system_key: string | null }>,
): CategoryLookup {
  const byName = new Map<string, string | null>();
  const bySystemKey = new Map<string, string>();

  for (const category of categories) {
    const name = category.name.trim().toLowerCase();
    const match = byName.get(name);
    byName.set(name, match === undefined || match === category.id ? category.id : null);
    if (category.system_key) bySystemKey.set(category.system_key, category.id);
  }

  return { byName, bySystemKey };
}

export function resolveCategoryId(
  pfc: ProviderCategory | null,
  lookup: CategoryLookup,
): string | null {
  const uncategorized = lookup.bySystemKey.get('uncategorized') ?? null;
  if (!pfc) return uncategorized;

  const transfer = lookup.bySystemKey.get('transfer') ?? lookup.byName.get('transfer');
  if (pfc.detailed === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT') {
    return lookup.bySystemKey.get('credit_card_payment') ?? lookup.byName.get('credit card payment') ??
      transfer ?? uncategorized;
  }

  const detailed = DETAILED[pfc.detailed];
  const detailedMatch = detailed && lookup.byName.get(detailed.toLowerCase());
  if (detailedMatch) return detailedMatch;
  if (pfc.primary === 'TRANSFER_IN' || pfc.primary === 'TRANSFER_OUT') return transfer ?? uncategorized;

  const primary = PRIMARY[pfc.primary];
  return (primary && lookup.byName.get(primary.toLowerCase())) || uncategorized;
}
