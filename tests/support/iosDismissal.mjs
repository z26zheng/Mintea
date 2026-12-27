import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../../apps/mintea/lib/useIosDismissalRecovery.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });

// One owner per harness. Preserve the dependency and callback semantics of
// the hook separately from each screen's existing layout-effect harness.
export function dismissalHarness(platform) {
  const timers = new Map();
  let last;
  let cleanup;
  let event;
  let id = 0;
  const modules = {
    react: {
      useEffectEvent(fn) { event = fn; return (...args) => event(...args); },
      useLayoutEffect(effect, [attempt]) {
        if (Object.is(last, attempt)) return;
        cleanup?.();
        last = attempt;
        cleanup = effect();
      },
    },
    'react-native': { Platform: { OS: platform } },
  };
  const hook = {};
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', outputText)(
    (name) => modules[name], hook, (callback, delay) => { timers.set(++id, { callback, delay }); return id; },
    (key) => timers.delete(key),
  );
  return {
    hook, timers,
    expire() {
      for (const [key, { callback }] of [...timers]) {
        timers.delete(key);
        callback();
      }
    },
    suspend() { cleanup?.(); cleanup = undefined; last = undefined; },
  };
}
