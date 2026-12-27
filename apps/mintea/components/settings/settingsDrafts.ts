import type { BankConnection, ProfileRow } from '@mintea/core';

type ProfileScope = Pick<ProfileRow, 'id' | 'household_id'>;

export type NameDraft = {
  value: string;
  profile: Pick<ProfileRow, 'id' | 'household_id' | 'updated_at' | 'display_name'>;
};

export type TimeZoneDraft = { value: string; profile: ProfileScope & Pick<ProfileRow, 'timezone'> };
export type BankPhoneDraft = {
  value: string;
  item: Pick<BankConnection, 'id' | 'household_id' | 'owner_user_id' | 'plaid_phone_number'>;
};

export function sameSettingsProfile(reviewed: ProfileScope, current: ProfileScope) {
  return reviewed.id === current.id && reviewed.household_id === current.household_id;
}

export function sameSettingsConnection(reviewed: BankPhoneDraft['item'], current: BankConnection) {
  return reviewed.id === current.id && reviewed.household_id === current.household_id
    && reviewed.owner_user_id === current.owner_user_id;
}

export type SignInEmailDraft = { value: string; sessionScope: object };
export type SetSignInEmailDraft = (draft?: SignInEmailDraft, expected?: SignInEmailDraft) => void;

export type SettingsDrafts = {
  email?: SignInEmailDraft;
  name?: NameDraft;
  timezone?: TimeZoneDraft;
  bankPhones: Partial<Record<string, BankPhoneDraft>>;
};

export function updateBankPhoneDraft(drafts: SettingsDrafts, id: string, draft: BankPhoneDraft | undefined): SettingsDrafts {
  if (draft) return { ...drafts, bankPhones: { ...drafts.bankPhones, [id]: draft } };
  const bankPhones = { ...drafts.bankPhones };
  delete bankPhones[id];
  return { ...drafts, bankPhones };
}

export function settingsDraftCount({ name, timezone, bankPhones, email }: SettingsDrafts): number {
  return Number(!!name) + Number(!!timezone) + Number(!!email) + Object.keys(bankPhones).length;
}
