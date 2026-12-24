import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function classes(element) {
  const opening = ts.isJsxElement(element) ? element.openingElement : element;
  const attribute = opening.attributes.properties.find((item) =>
    ts.isJsxAttribute(item) && item.name.getText() === 'className');
  return attribute?.initializer && ts.isStringLiteral(attribute.initializer)
    ? attribute.initializer.text.split(/\s+/) : [];
}

test('recorded sale fields reserve room for validation before they sit side by side', () => {
  const file = 'components/holdings/RecordedInvestmentSales.tsx';
  const source = ts.createSourceFile(file, readFileSync(new URL(`../apps/mintea/${file}`, import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function findAmounts(node) {
    if (ts.isJsxElement(node) && classes(node).includes('sm:flex-row')) {
      const wrappers = node.children.filter(ts.isJsxElement);
      const proceeds = wrappers.find((child) => child.getText().includes('Gross proceeds'));
      const fees = wrappers.find((child) => child.getText().includes('Selling fees'));
      if (proceeds && fees && proceeds !== fees) return [proceeds, fees];
    }
    return ts.forEachChild(node, findAmounts);
  }
  const amounts = findAmounts(source);
  assert.ok(amounts, 'the proceeds and selling fees share a responsive row');
  for (const wrapper of amounts) {
    assert.deepEqual(classes(wrapper).filter((value) => value.includes('flex-1')), ['sm:flex-1']);
  }
});
