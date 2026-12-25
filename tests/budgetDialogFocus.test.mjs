import assert from 'node:assert/strict';
import test from 'node:test';
import { budgetFieldHasFocus, focusBudgetDialogTarget } from '../apps/mintea/components/budget/budgetDialogFocus.ts';

function dialog() {
  const ids = new Map();
  const doc = { activeElement: null, getElementById: (id) => ids.get(id) ?? null };
  class Element {
    ownerDocument = doc;
    isConnected = true;
    active = true;
    visible = true;
    canFocus = true;
    unavailable = false;
    controls = new Set();
    scrolls = [];
    closest(selector) {
      if (selector.includes('aria-modal')) return this.active ? this : null;
      return this.unavailable && selector.includes(':disabled') ? this : null;
    }
    contains(control) { return this.controls.has(control); }
    matches(selector) { return Boolean(this.field && selector.includes('input')); }
    getClientRects() { return this.visible ? [{}] : []; }
    focus() { if (this.canFocus) doc.activeElement = this; }
    scrollIntoView(options) { this.scrolls.push(options); }
  }
  doc.defaultView = { HTMLElement: Element };
  const panel = new Element();
  function addControl(id) {
    const item = new Element();
    ids.set(id, item);
    panel.controls.add(item);
    return item;
  }
  return { panel, doc, addControl };
}

test('a scheduled heading focus respects a field already in use in this dialog', () => {
  const { panel, doc, addControl } = dialog();
  assert.equal(budgetFieldHasFocus(panel), false);
  const control = addControl('goal-name');
  doc.activeElement = control;
  assert.equal(budgetFieldHasFocus(panel), false);
  control.field = true;
  assert.equal(budgetFieldHasFocus(panel), true);
  control.unavailable = true;
  assert.equal(budgetFieldHasFocus(panel), false);
  control.unavailable = false;
  control.visible = false;
  assert.equal(budgetFieldHasFocus(panel), false);
  control.visible = true;
  panel.controls.delete(control);
  assert.equal(budgetFieldHasFocus(panel), false);
});

test('the web dialog can restore a remounted amount input without relying on its previous ref', () => {
  const { panel, doc, addControl } = dialog();
  const detachedRef = addControl('previous');
  panel.controls.delete(detachedRef);
  const field = addControl('weekly-amount');
  assert.equal(focusBudgetDialogTarget(panel, detachedRef, 'weekly-amount'), true);
  assert.equal(doc.activeElement, field);
  assert.deepEqual(field.scrolls, [{ block: 'nearest', inline: 'nearest' }]);
});

test('the dialog reports a failed focus attempt so the current stage can retry or use its heading', () => {
  const { panel, doc, addControl } = dialog();
  const heading = addControl('heading');
  const field = addControl('expense');
  field.canFocus = false;
  assert.equal(focusBudgetDialogTarget(panel, null, 'expense'), false);
  assert.deepEqual(field.scrolls, []);
  assert.equal(focusBudgetDialogTarget(panel, heading), true);
  assert.equal(doc.activeElement, heading);
  field.canFocus = true;
  assert.equal(focusBudgetDialogTarget(panel, field), true);
  assert.equal(doc.activeElement, field);
});

test('inactive dialogs and unavailable or out-of-dialog inputs never claim keyboard focus', () => {
  const { panel, doc, addControl } = dialog();
  const field = addControl('cap');
  panel.active = false;
  assert.equal(focusBudgetDialogTarget(panel, field), false);
  panel.active = true;
  field.unavailable = true;
  assert.equal(focusBudgetDialogTarget(panel, field), false);
  field.unavailable = false;
  field.visible = false;
  assert.equal(focusBudgetDialogTarget(panel, field), false);
  field.visible = true;
  panel.controls.delete(field);
  assert.equal(focusBudgetDialogTarget(panel, null, 'cap'), false);
  assert.equal(doc.activeElement, null);
});
