import { operatingExample } from '../../scripts/pricing/operations.mjs';

// Small SQL fixtures serve only a few households. Use a tiny
// invented rate card to isolate the transaction from real supplier prices.
export function fixtureOperations() {
  return { ...Object.fromEntries(Object.entries(operatingExample).map(([key, value]) =>
    [key, key.endsWith('Usd') ? 0 : value])), stageProjects: 0, databaseFloorGb: 1, buildMinutes: 0,
    productionHourlyUsd: 0.00001, busyHourlyUsd: 0.00001, mailUsd: 0.01, platformUsd: 0.01, mobileUsd: 0.01,
    organizationUsd: 0.01, appleAnnualUsd: 0.01, monitoringUsd: 0.01, securityUsd: 0.01, insuranceUsd: 0.01,
    workHours: 1, hourlyUsd: 0.01, publicLoads: 0, receiptMb: 0, receiptReadMb: 0, headroomPct: 0 };
}
