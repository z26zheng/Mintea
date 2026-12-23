import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../../apps/mintea/lib/useMotionAllowed.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });

// Use the same hooks and device event stream as the view consuming this module.
export function loadMotionHook(modules, browser = globalThis.window) {
  const exports = {};
  new Function('require', 'exports', 'window', outputText)((id) => modules[id], exports, browser);
  return exports;
}
