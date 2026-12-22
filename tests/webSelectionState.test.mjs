import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const web = require('react-native-web');

function scenarioControls() {
  const source = readFileSync(new URL('../apps/mintea/components/planning/CashFlowComparison.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: 'CashFlowComparison.tsx',
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  const resolve = (name) => name === 'react-native' ? web :
    ['@mintea/core', '../ui', './fields'].includes(name) ? {} : require(name);
  new Function('require', 'exports', outputText)(resolve, exports);
  return exports.ScenarioChoices;
}

test('React Native Web reports the active scenario and the no-changes choice as checked', () => {
  const choices = scenarioControls();
  const radioState = (selection) => {
    const html = renderToStaticMarkup(createElement(choices, {
      label: 'Forecast scenario', emptyLabel: 'No changes', selection,
      scenarios: [{ id: 'lease', name: 'New lease' }, { id: 'hours', name: 'Reduced hours' }],
      onChange: () => {},
    }));
    assert.match(html, /role="radiogroup"/);
    return [...html.matchAll(/<[^>]*role="radio"[^>]*>/g)].map(([tag]) => tag.match(/aria-checked="([^"]*)"/)?.[1]);
  };
  assert.deepEqual(radioState('hours'), ['false', 'false', 'true']);
  assert.deepEqual(radioState(null), ['true', 'false', 'false']);
});

test('Family account and recipient checkboxes expose the same state as their visible checkmarks', () => {
  const source = readFileSync(new URL('../apps/mintea/components/reports/FamilyReports.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source + '\nexport { FamilyChoices };', {
    fileName: 'FamilyReports.tsx',
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const resolve = (name) => {
    if (name === 'react-native') return web;
    if (name === '@expo/vector-icons/Ionicons') return { __esModule: true, default: () => null };
    if (name.endsWith('/theme')) return { useTheme: () => ({ colors: { surface: '#fff' } }) };
    if (name === 'react' || name.startsWith('react/')) return require(name);
    return {};
  };
  new Function('require', 'exports', outputText)(resolve, exports);
  for (const label of ['Accounts', 'Recipients']) {
    const html = renderToStaticMarkup(createElement(exports.FamilyChoices, {
      label, items: [{ id: 'a', label: 'First' }, { id: 'b', label: 'Second' }],
      selected: 1, busy: false, isChecked: (id) => id === 'b', toggle: () => {},
    }));
    const checks = [...html.matchAll(/<[^>]*role="checkbox"[^>]*>/g)];
    assert.deepEqual(checks.map(([tag]) => tag.match(/aria-checked="([^"]*)"/)?.[1]), ['false', 'true']);
  }
});
