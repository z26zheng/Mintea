import { noticeExample } from '../../scripts/check-financial-notices.mjs';
import { policyFor } from '../../scripts/financial-notices/policy.mjs';

// Deliberately fictional. Exercise the match branch without a provider,
// mailbox, live credentials, database or production configuration.
export function syntheticEvidence(channel) {
  const input = noticeExample(channel);
  const { notices } = policyFor(channel);
  input.stage = 'live';
  for (const [index, rule] of input.rules.entries()) {
    Object.assign(rule, {
      authority: 'provider_confirmed', evidence: index + 1, supportOwner: 90, maxDelaySeconds: 120,
      leadSeconds: notices[rule.kind].timing === 'before_execution' ? 86_400 : 0,
    });
  }
  for (const receipt of input.receipts) Object.assign(receipt, { verified: true, contentChecked: true });
  return input;
}
