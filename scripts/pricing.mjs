#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { example, freeExample, validateScenario, validateFreeScenario } from './pricing/households.mjs';
import { checkEconomics, checkFreeLaunch, reviewExample, freeReviewExample, scenarioId, freeScenarioId } from './pricing/decision.mjs';

const usage = 'Use --example, --example-free, or --html. With a private scenario on standard input, use --check, --report, --id, --html-input, --check-free, --report-free, or --id-free.';
const sample = { scenario: example, evidence: reviewExample };

async function privateInput(validate = validateScenario) {
  if (process.stdin.isTTY) throw new Error('Provide the private scenario through standard input.');
  const parts = [];
  let size = 0;
  for await (const part of process.stdin) {
    size += part.byteLength;
    if (size > 16384) throw new Error('The scenario exceeds the 16 KiB limit.');
    parts.push(part);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new Error('Enter the pricing example as valid JSON.');
  }
  if (!data || Object.keys(data).sort().join(',') !== 'evidence,scenario' ||
      !Object.hasOwn(data, 'scenario') || !Object.hasOwn(data, 'evidence')) {
    throw new Error('Provide a scenario and evidence dates only.');
  }
  validate(data.scenario);
  return data;
}

function html(scenario, custom) {
  // The browser normalizes CRLF and lone CR when parsing inline scripts.
  // Hash the exact text it executes, including on Windows checkouts.
  const source = name => readFileSync(new URL('./pricing/' + name, import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
  // Only validated numeric fields cross into the local calculator. The review
  // dates cannot be set here and the output cannot grant any entitlement.
  const code = [
    source('households.mjs'),
    'const initial = ' + JSON.stringify(scenario) + ';',
    'const isCustom = ' + String(custom) + ';',
    source('calculator.js'),
  ].join('\n');
  const hash = createHash('sha256').update(code).digest('base64');
  return source('calculator.html').replace('CODE_HASH', hash).replace('CALCULATOR_CODE', () => code);
}

async function main() {
  const [mode] = process.argv.slice(2);
  if (process.argv.length !== 3) throw new Error(usage);
  switch (mode) {
    case '--example':
      console.log(JSON.stringify(sample, null, 2));
      return;
    case '--example-free':
      console.log(JSON.stringify({ scenario: freeExample, evidence: freeReviewExample }, null, 2));
      return;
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
    case '--id':
      console.log(scenarioId((await privateInput()).scenario));
      return;
    case '--report':
    case '--check': {
      const { scenario, evidence } = await privateInput();
      const result = checkEconomics(scenario, evidence);
      const { economicsPass, blockers } = result;
      console.log(JSON.stringify(mode === '--check' ? { economicsPass, blockers } : result, null, 2));
      process.exitCode = result.economicsPass ? 0 : 1;
      return;
    }
    case '--html':
    case '--html-input':
      console.log(html(mode === '--html' ? example : (await privateInput()).scenario, mode === '--html-input'));
      return;
    default: throw new Error(usage);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 2;
});
