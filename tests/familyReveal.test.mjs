import assert from 'node:assert/strict';
import test from 'node:test';

import { focusRevealedFamilyRow, newlyRevealedRows } from '../apps/mintea/components/family/familyReveal.ts';

function controls() {
  const body = {};
  const doc = { body, activeElement: body, visibilityState: 'visible' };
  class Row {
    ownerDocument = doc;
    isConnected = true;
    hidden = false;
    scrolled = false;
    closest() { return this.hidden ? this : null; }
    getClientRects() { return [{}]; }
    focus() { doc.activeElement = this; }
    scrollIntoView() { this.scrolled = true; }
  }
  doc.defaultView = { HTMLElement: Row };
  return { doc, Row };
}

test('loading the last two sharing changes identifies the first newly visible record', () => {
  const firstPage = Array.from({ length: 20 }, (_, index) => `event-${index + 1}`);
  const finalPage = [...firstPage, 'event-21', 'event-22'];
  assert.deepEqual(newlyRevealedRows(firstPage, finalPage), ['event-21', 'event-22']);
  assert.deepEqual(newlyRevealedRows(firstPage, [...firstPage].reverse()), []);
  assert.deepEqual(newlyRevealedRows(firstPage, [...finalPage, 'event-22']), ['event-21', 'event-22']);
});

test('focus moves from a load control or from document body when the final page removes it', () => {
  const { doc, Row } = controls();
  const load = new Row();
  const added = new Row();
  doc.activeElement = load;
  assert.equal(focusRevealedFamilyRow(added, load, doc), true);
  assert.equal(doc.activeElement, added);
  assert.equal(added.scrolled, true);

  load.isConnected = false;
  doc.activeElement = doc.body;
  assert.equal(focusRevealedFamilyRow(added, load, doc), true);
  assert.equal(doc.activeElement, added);
});

test('a pending reveal respects later keyboard focus and hidden account access', () => {
  const { doc, Row } = controls();
  const load = new Row();
  const added = new Row();
  const elsewhere = new Row();
  doc.activeElement = elsewhere;
  assert.equal(focusRevealedFamilyRow(added, load, doc), false);
  assert.equal(doc.activeElement, elsewhere);

  doc.activeElement = doc.body;
  added.hidden = true;
  assert.equal(focusRevealedFamilyRow(added, load, doc), false);
  assert.equal(added.scrolled, false);
});
