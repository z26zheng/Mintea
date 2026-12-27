import test from 'node:test';
import assert from 'node:assert/strict';
import { activateChoiceWithSpace, enterPickerResults, moveInlineRadio, movePickerFocus, movePickerRadioFocus } from '../apps/mintea/lib/choiceKeyboard.ts';

function fixture(...roles) {
  const ownerDocument = {};
  const actions = [];
  const group = { querySelectorAll: () => items };
  const items = roles.map((role, index) => ({
    tagName: 'DIV', ownerDocument,
    closest(selector) { return selector === '[role="radiogroup"]' || selector === '[role="group"]' ? group : this.disabled ? this : null; },
    getAttribute(name) { return name === 'role' ? role : name === 'aria-checked' ? String(Boolean(this.checked)) : null; },
    click() { actions.push(['click', index]); },
    focus() { ownerDocument.activeElement = this; actions.push(['focus', index]); },
  }));
  ownerDocument.activeElement = items[0];
  function key(key, props = {}) {
    return {
      key, currentTarget: group, target: ownerDocument.activeElement, nativeEvent: {}, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, ...props,
    };
  }
  return { items, actions, key };
}

test('search arrows enter available picker choices without applying them or changing text input keys', () => {
  for (const role of ['radio', 'button']) {
    const { items, key, actions } = fixture(role, role, role, role);
    items[0].disabled = items[3].disabled = true;
    const input = { tagName: 'INPUT', closest: () => null };
    const search = (name, props) => key(name, { target: input, ...props });
    for (const [name, index] of [['ArrowDown', 1], ['ArrowUp', 2]]) {
      const event = search(name);
      enterPickerResults(event);
      assert.equal(event.defaultPrevented, true);
      assert.deepEqual(actions.splice(0), [['focus', index]]);
    }
    for (const event of [
      ...['ArrowLeft', 'ArrowRight', 'Tab', 'Home', 'End', ' ', 'Enter', 'Escape'].map((name) => search(name)),
      ...['altKey', 'metaKey', 'shiftKey', 'ctrlKey', 'isComposing'].map((flag) => search('ArrowDown', { nativeEvent: { [flag]: true } })),
      key('ArrowUp'), search('ArrowDown', { defaultPrevented: true }),
      search('ArrowDown', { target: { tagName: 'INPUT', closest: () => ({}) } }),
    ]) {
      const prevented = event.defaultPrevented;
      enterPickerResults(event);
      assert.equal(event.defaultPrevented, prevented);
    }
    items[1].disabled = items[2].disabled = true;
    const empty = search('ArrowDown');
    enterPickerResults(empty);
    assert.equal(empty.defaultPrevented, false);
    assert.deepEqual(actions, []);
  }
});

test('Space activates a focused custom choice once and prevents scrolling during repeat', () => {
  for (const role of ['checkbox', 'radio', 'switch']) {
    for (const space of [' ', 'Spacebar']) {
      const { key, actions } = fixture(role);
      for (const repeat of [false, true, true]) {
        const event = key(space, { repeat });
        activateChoiceWithSpace(event);
        assert.equal(event.defaultPrevented, true);
      }
      assert.deepEqual(actions, [['click', 0]]);
    }
  }
});

test('native controls, editable regions and other keyboard gestures remain untouched', () => {
  const { key, items, actions } = fixture('checkbox', 'checkbox');
  const check = (name, options) => {
    const event = key(name, options);
    activateChoiceWithSpace(event);
    assert.equal(event.defaultPrevented, Boolean(options?.defaultPrevented));
    assert.deepEqual(actions, []);
  };
  for (const name of ['Tab', 'Enter', 'ArrowRight', 'Escape']) check(name);
  for (const flag of ['defaultPrevented', 'metaKey', 'altKey', 'ctrlKey', 'shiftKey', 'isComposing']) check(' ', { [flag]: true });
  for (const target of [items[1], null, {}]) check(' ', { target });
  for (const flag of ['isContentEditable', 'disabled']) {
    items[0][flag] = true;
    check(' ');
    items[0][flag] = false;
  }
  for (const tag of ['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'A']) {
    items[0].tagName = tag;
    check(' ');
  }
  for (const role of ['button', 'textbox', 'link', null]) {
    const other = fixture(role);
    activateChoiceWithSpace(other.key(' '));
    assert.deepEqual(other.actions, []);
  }
});

test('inline groups wrap and skip disabled choices, including Home and End', () => {
  const { key, actions, items } = fixture('radio', 'radio', 'radio', 'radio');
  items[1].disabled = true;
  for (const [name, expected] of [['ArrowRight', 2], ['ArrowDown', 3], ['ArrowRight', 0], ['ArrowLeft', 3],
      ['ArrowUp', 2], ['Home', 0], ['End', 3]]) {
    const event = key(name);
    moveInlineRadio(event);
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(actions.splice(0), [['focus', expected], ['click', expected]]);
  }
  items[3].checked = true;
  moveInlineRadio(key('End'));
  assert.deepEqual(actions.splice(0), [['focus', 3]]);
  for (const event of [key('Tab'), key(' '), key('ArrowUp', { target: items[1] }), key('ArrowRight', { defaultPrevented: true }),
      key('ArrowDown', { nativeEvent: { metaKey: true } }), key('ArrowRight', { nativeEvent: { isComposing: true } })]) {
    moveInlineRadio(event);
  }
  assert.deepEqual(actions, []);
});

test('chart picker arrows move focus and leave the current selection in place until confirmation', () => {
  const { actions, items, key } = fixture('button', 'button', 'button', 'button');
  items[1].disabled = true;
  for (const [name, next] of [['ArrowDown', 2], ['End', 3], ['ArrowRight', 0], ['ArrowLeft', 3], ['Home', 0]]) {
    const event = key(name);
    movePickerFocus(event);
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(actions.splice(0), [['focus', next]]);
  }
  for (const event of [key('Enter'), key(' '), key('Tab'), key('Escape'), key('ArrowUp', { nativeEvent: { altKey: true } })]) {
    movePickerFocus(event);
    assert.equal(event.defaultPrevented, false);
  }
  assert.deepEqual(actions, []);
});


test('picker arrows skip unavailable radios and Space confirms the focused choice', () => {
  const { actions, items, key } = fixture('radio', 'radio', 'radio', 'radio', 'radio');
  items[0].checked = true;
  items[1].disabled = items[4].disabled = true;
  movePickerRadioFocus(key('ArrowDown'));
  movePickerRadioFocus(key('End'));
  movePickerRadioFocus(key('ArrowDown'));
  movePickerRadioFocus(key('ArrowUp'));
  assert.deepEqual(actions, [['focus', 2], ['focus', 3], ['focus', 0], ['focus', 3]]);
  assert.equal(items[0].checked, true);
  assert.equal(items[3].checked, undefined);
  for (const name of ['Enter', ' ', 'Escape', 'Tab']) {
    const event = key(name);
    movePickerRadioFocus(event);
    assert.equal(event.defaultPrevented, false);
  }
  activateChoiceWithSpace(key(' '));
  assert.deepEqual(actions.at(-1), ['click', 3]);

  actions.length = 0;
  items.forEach((item) => { item.disabled = true; });
  const disabled = key('ArrowUp');
  movePickerRadioFocus(disabled);
  assert.equal(disabled.defaultPrevented, false);
  assert.deepEqual(actions, []);
});
