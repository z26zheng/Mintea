#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  blendedChannelExample, channelDownsideExample, compareBlendedChannels, compareChannelDownside, compareWebChannel, evaluateFreeBankCapacity,
  compareRefreshPack, refreshPackExample, connectPilot,
  example, freeBankLimitsExample, freeExample, openingExample, validateOpening, validateScenario, validateFreeScenario,
  webCostExample, webRates,
} from './pricing/households.mjs';
import { operatingExample, projectOperations, applyOperations } from './pricing/operations.mjs';
import { providerComparisonExample, compareProviderCosts } from './pricing/provider-comparison.mjs';
import { checkConnectPilot, checkEconomics, checkFreeLaunch, reviewExample, freeReviewExample, scenarioId, freeScenarioId } from './pricing/decision.mjs';

const usage = 'Use --example-operations and --report-operations to estimate shared infrastructure and overhead. Use --example-connect and --check-connect to check the launch bundle. For an initial checkout budget, use --example-connect-budget, --sql-connect-snapshot, --report-connect-budget, --id-connect-budget, or --sql-connect-budget with the privately approved fingerprint. Use --html-connect for the offline pilot calculator or --example, --example-free, --example-web or --html for comparisons. To compare bank feeds, use --example-providers and --report-providers. For optional live balance packs, use --example-refresh-pack and --report-refresh-pack. For web pricing research, pipe the private web scenario to --report-web. To combine Apple, Play and web, use --example-mix and --report-mix. To test separate channel assumptions, use --example-channel-downside and --report-channel-downside. With a private scenario on standard input, use --check, --check-opening, --report, --id, --html-input, --check-free, --report-free, or --id-free. To size free bank linking, use --example-free-bank-capacity and --report-free-bank-capacity. For a deployed free rollout, use --example-provider-budget, --example-enrollment, --example-receipt-budget, --sql-free-rollout, --id-free-rollout, --check-free-rollout or --report-free-rollout.';
const renewalUsage = ' For renewal runway, use --example-connect-renewals, --sql-connect-renewals, --check-connect-renewals, or --sql-review-connect-renewals with the approved review ID.';
const sample = { scenario: example, opening: openingExample, evidence: reviewExample };
const connectDefaults = { ...example, ...connectPilot, lossesPct: 4, worstLossesPct: 4, extraSupportUsd: 0.25,
  fixedUsd: 0, pendingCostsUsd: 0, otherProviderUsd: 0 };
const connectExample = applyOperations(connectDefaults, operatingExample);

async function readPrivateJson() {
  if (process.stdin.isTTY) throw new Error('Provide the private scenario through standard input.');
  const parts = [];
  let size = 0;
  for await (const part of process.stdin) {
    size += part.byteLength;
    if (size > 16384) throw new Error('The scenario exceeds the 16 KiB limit.');
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new Error('Enter the pricing example as valid JSON.');
  }
}

async function privateInput(validate = validateScenario) {
  const data = await readPrivateJson();
  const paid = validate === validateScenario;
  const allowed = paid ? ['scenario', 'opening', 'evidence'] : ['scenario', 'evidence'];
  if (!data || Object.keys(data).some(key => !allowed.includes(key)) ||
      !Object.hasOwn(data, 'scenario') || !Object.hasOwn(data, 'evidence')) {
    throw new Error('Provide the scenario, evidence dates and any opening assumptions from the example.');
  }
  validate(data.scenario);
  if (paid) validateOpening(data.opening);
  return data;
}

function html(scenario, custom, opening = openingExample) {
  // The browser normalizes CRLF and lone CR when parsing inline scripts.
  // Hash the exact text it executes, including on Windows checkouts.
  const source = name => readFileSync(new URL('./pricing/' + name, import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
  // Only validated numeric fields cross into the local calculator. The review
  // dates cannot be set here and the output cannot grant any entitlement.
  const code = [
    source('households.mjs'),
    source('operations.mjs'),
    source('provider-comparison.mjs'),
    'const initial = ' + JSON.stringify(scenario) + ';',
    'const initialOpening = ' + JSON.stringify(opening) + ';',
    'const isCustom = ' + String(custom) + ';',
    'const itemizeByDefault = ' + String(scenario === connectExample) + ';',
    source('calculator.js'),
  ].join('\n');
  const hash = createHash('sha256').update(code).digest('base64');
  return source('calculator.html').replace('CODE_HASH', hash).replace('CALCULATOR_CODE', () => code);
}

async function main() {
  const [mode, approvedId, ...extra] = process.argv.slice(2);
  if (extra.length || (['--sql-connect-budget', '--sql-review-connect-renewals'].includes(mode) ? !approvedId : approvedId !== undefined)) throw new Error(usage + renewalUsage);
  switch (mode) {
    case '--example':
      console.log(JSON.stringify(sample, null, 2));
      return;
    case '--example-operations':
      console.log(JSON.stringify({ households: example.households, paying: example.paying,
        checkoutLimit: example.households, payoutLagMonths: example.payoutLagMonths, operations: operatingExample }, null, 2));
      return;
    case '--report-operations': {
      const data = await readPrivateJson();
      const fields = ['households', 'paying', 'checkoutLimit', 'payoutLagMonths', 'operations'];
      if (!data || Object.keys(data).length !== fields.length || !fields.every(key => Object.hasOwn(data, key))) {
        throw new Error('Enter only the inputs from the operating example.');
      }
      console.log(JSON.stringify(projectOperations(data.operations, data), null, 2));
      return;
    }
    case '--example-connect':
      console.log(JSON.stringify({ ...sample, scenario: connectExample }, null, 2));
      return;
    case '--check-connect': {
      const { scenario, evidence, opening } = await privateInput();
      const decision = checkConnectPilot(scenario, evidence, new Date(), opening);
      console.log(JSON.stringify(decision, null, 2));
      process.exitCode = decision.connectCostPass ? 0 : 1;
      return;
    }
    case '--example-connect-budget': {
      const { connectBudgetExample } = await import('./pricing/connect-budget.mjs');
      console.log(JSON.stringify(connectBudgetExample, null, 2));
      return;
    }
    case '--sql-connect-snapshot': {
      const { connectBudgetSnapshotSql } = await import('./pricing/connect-budget.mjs');
      process.stdout.write(connectBudgetSnapshotSql());
      return;
    }
    case '--example-connect-renewals': {
      const { connectRenewalExample } = await import('./pricing/connect-renewals.mjs');
      console.log(JSON.stringify(connectRenewalExample, null, 2));
      return;
    }
    case '--sql-connect-renewals': {
      const { connectRenewalSnapshotSql } = await import('./pricing/connect-renewals.mjs');
      process.stdout.write(connectRenewalSnapshotSql());
      return;
    }
    case '--sql-review-connect-renewals': {
      const { connectRenewalReviewSql } = await import('./pricing/connect-renewals.mjs');
      const result = connectRenewalReviewSql(await readPrivateJson(), approvedId);
      if (!result.pass) {
        console.error(JSON.stringify({ pass: false, blockers: result.blockers }));
        process.exitCode = 1;
        return;
      }
      process.stdout.write(result.sql);
      return;
    }
    case '--check-connect-renewals': {
      const { checkConnectRenewals } = await import('./pricing/connect-renewals.mjs');
      const decision = checkConnectRenewals(await readPrivateJson());
      console.log(JSON.stringify(decision, null, 2));
      process.exitCode = decision.pass ? 0 : 1;
      return;
    }
    case '--report-connect-budget':
    case '--id-connect-budget':
    case '--sql-connect-budget': {
      const { checkConnectBudget, connectBudgetSql } = await import('./pricing/connect-budget.mjs');
      const input = await readPrivateJson();
      const result = mode === '--sql-connect-budget' ? connectBudgetSql(input, approvedId) : checkConnectBudget(input);
      if (mode === '--report-connect-budget') {
        const { pass, blockers, lateApprovalReserveRequiredUsd, runoff } = result;
        console.log(JSON.stringify({ pass, blockers, lateApprovalReserveRequiredUsd, runoff }, null, 2));
        process.exitCode = pass ? 0 : 1;
        return;
      }
      if (!result.pass) {
        console.error(JSON.stringify({ pass: false, blockers: result.blockers,
          lateApprovalReserveRequiredUsd: result.lateApprovalReserveRequiredUsd }));
        process.exitCode = 1;
        return;
      }
      process.stdout.write(mode === '--id-connect-budget' ? result.id + '\n' : result.sql);
      return;
    }
    case '--example-providers':
      console.log(JSON.stringify({ scenario: example, providers: providerComparisonExample }, null, 2));
      return;
    case '--report-providers': {
      const input = await readPrivateJson();
      if (!input || Object.keys(input).sort().join(',') !== 'providers,scenario') {
        throw new Error('Use the provider example with just the paid scenario and the second provider assumptions.');
      }
      const comparison = compareProviderCosts(validateScenario(input.scenario), input.providers);
      console.log(JSON.stringify({ researchOnly: true, ...comparison }, null, 2));
      if (comparison.reason) process.exitCode = 1;
      return;
    }
    case '--example-refresh-pack':
      console.log(JSON.stringify({ scenario: example, pack: refreshPackExample }, null, 2));
      return;
    case '--report-refresh-pack': {
      const input = await readPrivateJson();
      if (!input || Object.keys(input).sort().join(',') !== 'pack,scenario') {
        throw new Error('Use the refresh pack example with just a paid scenario and a pack.');
      }
      const comparison = compareRefreshPack(input.scenario, input.pack);
      console.log(JSON.stringify({ researchOnly: true, ...comparison }, null, 2));
      if (comparison.reason) process.exitCode = 1;
      return;
    }
    case '--example-web':
      console.log(JSON.stringify({ scenario: example, webCosts: webCostExample }, null, 2));
      return;
    case '--report-web': {
      const input = await readPrivateJson();
      if (!input || Object.keys(input).sort().join(',') !== 'scenario,webCosts') {
        throw new Error('Use the web example with just a paid scenario and extra web costs.');
      }
      const comparison = compareWebChannel(input.scenario, input.webCosts);
      console.log(JSON.stringify({ researchOnly: true, assumedRates: webRates, ...comparison }, null, 2));
      if (comparison.reason) process.exitCode = 1;
      return;
    }
    case '--example-mix':
      console.log(JSON.stringify({ scenario: example, channels: blendedChannelExample }, null, 2));
      return;
    case '--report-mix': {
      const input = await readPrivateJson();
      if (!input || Object.keys(input).sort().join(',') !== 'channels,scenario') {
        throw new Error('Use the mixed channel example with just a paid scenario and channel assumptions.');
      }
      const comparison = compareBlendedChannels(input.scenario, input.channels);
      console.log(JSON.stringify({ researchOnly: true, assumedRates: webRates, ...comparison }, null, 2));
      if (comparison.reason) process.exitCode = 1;
      return;
    }
    case '--example-channel-downside':
      console.log(JSON.stringify({ scenario: example, channels: blendedChannelExample, assumptions: channelDownsideExample }, null, 2));
      return;
    case '--report-channel-downside': {
      const input = await readPrivateJson();
      if (!input || Object.keys(input).sort().join(',') !== 'assumptions,channels,scenario') {
        throw new Error('Use the channel downside example with a paid scenario, channels and downside assumptions.');
      }
      const comparison = compareChannelDownside(input.scenario, input.channels, input.assumptions);
      console.log(JSON.stringify({ researchOnly: true, assumedRates: webRates, ...comparison }, null, 2));
      if (comparison.reason) process.exitCode = 1;
      return;
    }
    case '--example-free':
      console.log(JSON.stringify({ scenario: freeExample, evidence: freeReviewExample }, null, 2));
      return;
    case '--example-free-bank-capacity':
      console.log(JSON.stringify({ scenario: freeExample, limits: freeBankLimitsExample }, null, 2));
      return;
    case '--report-free-bank-capacity': {
      const input = await readPrivateJson();
      if (!input || Object.keys(input).sort().join(',') !== 'limits,scenario') {
        throw new Error('Use the free bank capacity example with just a free scenario and bank limits.');
      }
      const capacity = evaluateFreeBankCapacity(input.scenario, input.limits);
      console.log(JSON.stringify({ researchOnly: true, ...capacity }, null, 2));
      if (!capacity.financial) process.exitCode = 1;
      return;
    }
    case '--id-free':
      console.log(freeScenarioId((await privateInput(validateFreeScenario)).scenario));
      return;
    case '--check-free':
    case '--report-free': {
      const { scenario, evidence } = await privateInput(validateFreeScenario);
      const result = checkFreeLaunch(scenario, evidence);
      const { freeLaunchPass, blockers } = result;
      console.log(JSON.stringify(mode === '--check-free' ? { freeLaunchPass, blockers } : result, null, 2));
      process.exitCode = freeLaunchPass ? 0 : 1;
      return;
    }
    case '--example-provider-budget': {
      const { providerBudgetExample } = await import('./pricing/provider-exposure.mjs');
      console.log(JSON.stringify(providerBudgetExample, null, 2));
      return;
    }
    case '--example-enrollment': {
      const { enrollmentExample } = await import('./pricing/free-rollout.mjs');
      console.log(JSON.stringify(enrollmentExample, null, 2));
      return;
    }
    case '--example-receipt-budget': {
      const { receiptBudgetExample } = await import('./pricing/free-rollout.mjs');
      console.log(JSON.stringify(receiptBudgetExample, null, 2));
      return;
    }
    case '--id-free-rollout': {
      const { freeRolloutId } = await import('./pricing/free-rollout.mjs');
      console.log(freeRolloutId(await readPrivateJson()));
      return;
    }
    case '--sql-free-rollout': {
      const { freeRolloutSnapshotSql } = await import('./pricing/free-rollout.mjs');
      process.stdout.write(freeRolloutSnapshotSql());
      return;
    }
    case '--check-free-rollout':
    case '--report-free-rollout': {
      const { checkFreeRollout } = await import('./pricing/free-rollout.mjs');
      const input = await readPrivateJson();
      const result = checkFreeRollout(input, new Date(), { includeCapacity: mode === '--report-free-rollout' });
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.freeRolloutPass ? 0 : 1;
      return;
    }
    case '--id': {
      const { scenario, opening } = await privateInput();
      console.log(scenarioId(scenario, opening));
      return;
    }
    case '--report':
    case '--check-opening':
    case '--check': {
      const { scenario, evidence, opening } = await privateInput();
      const result = checkEconomics(scenario, evidence, new Date(), opening);
      if (mode === '--check-opening') {
        const { openingCostPass, openingBlockers } = result;
        console.log(JSON.stringify({ openingCostPass, blockers: openingBlockers }, null, 2));
        process.exitCode = openingCostPass ? 0 : 1;
        return;
      }
      const { economicsPass, blockers } = result;
      console.log(JSON.stringify(mode === '--check' ? { economicsPass, blockers } : result, null, 2));
      process.exitCode = result.economicsPass ? 0 : 1;
      return;
    }
    case '--html-connect':
      console.log(html(connectExample, false));
      return;
    case '--html':
      console.log(html(example, false));
      return;
    case '--html-input': {
      const { scenario, opening } = await privateInput();
      console.log(html(scenario, true, opening));
      return;
    }
    default: throw new Error(usage + renewalUsage);
  }
}

main().catch(error => {
  const mode = process.argv[2];
  if (['--check-free-rollout', '--report-free-rollout', '--id-free-rollout'].includes(mode)) console.error('Invalid private free rollout input. See the pricing runbook.');
  else if (mode === '--sql-free-rollout') console.error('Could not prepare the free rollout snapshot query.');
  else if (['--report-connect-budget', '--id-connect-budget', '--sql-connect-budget', '--sql-connect-snapshot'].includes(mode)) {
    console.error('Could not prepare the initial Connect budget review. Check the private inputs and command arguments.');
  } else if (['--sql-connect-renewals', '--check-connect-renewals', '--sql-review-connect-renewals'].includes(mode)) {
    console.error('Could not prepare the private Connect renewal review. See docs/CONNECT_RENEWALS.md.');
  } else console.error(error.message);
  process.exitCode = 2;
});
