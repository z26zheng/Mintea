import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';

function compile(path) {
  const filename = new URL(path, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    fileName: filename.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  return new Function('require', 'exports', 'document', 'window', 'URL', outputText);
}

const loadHandoff = compile('../apps/mintea/lib/fileHandoff.ts');
const loadDownload = compile('../apps/mintea/lib/webDownload.ts');
const loadSaveFile = compile('../apps/mintea/lib/saveFile.web.ts');

export function browserFileHandoff() {
  const files = [];
  const blobs = new Map();
  let id = 0;
  let waitForLock;
  let afterHandoff;
  const document = Object.assign(new EventTarget(), {
    visibilityState: 'visible', body: { appendChild() {} },
    createElement(tag) {
      assert.equal(tag, 'a');
      return { click() { files.push({ name: this.download, blob: blobs.get(this.href) }); }, remove() {} };
    },
  });
  const window = Object.assign(new EventTarget(), {
    setTimeout(cleanup) {
      afterHandoff?.();
      cleanup();
    },
  });
  const URL = {
    createObjectURL(blob) {
      const url = `blob:fixture-${++id}`;
      blobs.set(url, blob);
      return url;
    },
    revokeObjectURL(url) { blobs.delete(url); },
  };
  function load(module, imports) {
    const exports = {};
    module((name) => {
      assert.ok(Object.hasOwn(imports, name), name);
      return imports[name];
    }, exports, document, window, URL);
    return exports;
  }
  const fileHandoff = load(loadHandoff, { './requestDeadline': { withRequestDeadline } });
  const download = load(loadDownload, { './webAuthStorage': { async withBrowserAuthLock(handoff) {
    await waitForLock?.();
    return handoff();
  } } });
  const web = load(loadSaveFile, { './fileHandoff': fileHandoff, './webDownload': download });
  return {
    files, fileHandoff, saveTextFile: web.saveTextFile,
    waitForLock: (callback) => { waitForLock = callback; },
    afterHandoff: (callback) => { afterHandoff = callback; },
    blur: () => window.dispatchEvent(new Event('blur')),
    visibility(state) {
      document.visibilityState = state;
      document.dispatchEvent(new Event('visibilitychange'));
    },
  };
}
