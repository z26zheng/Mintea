import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { plaidConnectionRefreshFeedback } from '../packages/core/src/domain/plaidSync.ts';

const source = readFileSync(new URL('../apps/mintea/components/PlaidConnectOptions.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function renderFeedback(result, afterReconnect) {
  const feedback = plaidConnectionRefreshFeedback(result, { afterReconnect });
  const routes = [];
  const modals = [];
  const node = (type, props) => ({ type, props });
  const modules = {
    react: { useRef: () => ({ current: null }) },
    'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': { Text: 'Text', View: 'View' },
    'expo-router': { useRouter: () => ({ push: path => routes.push(path) }) },
    './ui': { Button: 'Button' },
    '../lib/usePlaidConnect': { usePlaidConnectionFeedback: () => ({
      feedback, isPending: false, dismiss: () => {}, retry: () => assert.fail('Coverage help must not retry the bank'),
    }) },
    '../lib/routeModal': { useRouteModal: () => (...args) => modals.push(args) },
  };
  const exports = {};
  new Function('require', 'exports', outputText)(specifier => modules[specifier] ?? {}, exports);
  const findButtons = node => {
    if (Array.isArray(node)) return node.flatMap(findButtons);
    if (node?.type === 'Button') return [node.props];
    return node?.props ? findButtons(node.props.children) : [];
  };
  const buttons = findButtons(exports.PlaidConnectionFeedback());
  return { feedback, buttons, routes, modals };
}

const paused = { reconnectVerified: false, pausedConnections: 1, reconnectCoverageUnavailable: true };

test('a coverage-blocked owner reconnect opens verified Help and statement import', () => {
  const { feedback, buttons, routes, modals } = renderFeedback(paused, true);
  assert.equal(feedback.afterReconnect, true);
  assert.equal(feedback.notice.kind, 'coverage');
  assert.deepEqual(buttons.map(({ label }) => label), ['Open Mintea Help', 'Import a statement', 'Dismiss']);
  buttons[0].onPress();
  assert.deepEqual(routes, ['/help']);

  const opener = {};
  buttons[1].onPress({ currentTarget: opener });
  assert.equal(modals.length, 1);
  assert.equal(modals[0][0], '/import');
  assert.equal(modals[0][1], opener);
  assert.equal(typeof modals[0][2], 'function');
});

test('ordinary pauses and verified repairs keep their existing connection action', () => {
  for (const [result, afterReconnect] of [
    [paused, false], [{ ...paused, reconnectVerified: true }, true],
    [{ ...paused, reconnectCoverageUnavailable: false }, true],
  ]) {
    const { feedback, buttons } = renderFeedback(result, afterReconnect);
    assert.equal(feedback.notice.kind, 'paused');
    assert.deepEqual(buttons.map(({ label }) => label), ['Review connections', 'Dismiss']);
  }
});
