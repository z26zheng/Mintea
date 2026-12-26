import { canonicalVersions, legacyFiles } from '../../scripts/release/migration-history.mjs';

export const standard = {
  ledger: true, notification_states: true, notifications: true,
  family_activity: false, contributions: false, family_views: false, public_legacy: false,
  owner_controls: false, definitions_match: false, archive: false, archive_private: false,
  can_install_erasure: true, erasure_installed: false,
};
export const preview = {
  ...standard, family_activity: true, contributions: true, family_views: true, public_legacy: true,
  owner_controls: true, definitions_match: true,
};
export const reconciled = { ...standard, owner_controls: true, archive: true, archive_private: true, erasure_installed: true };
export const initial = canonicalVersions.filter(version => version <= '20260809000600');
export const mixed = [...initial, ...legacyFiles.map(name => name.slice(0, 14))].sort();
export const completed = [...mixed, ...canonicalVersions.slice(initial.length)];
