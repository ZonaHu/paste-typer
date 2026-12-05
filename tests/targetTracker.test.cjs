const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function setupWithDocument({ closedRoots = new Map(), clock = Date } = {}) {
  const listeners = {};
  const document = { activeElement: null, addEventListener(type, listener) { listeners[type] = listener; } };
  const chrome = { dom: { openOrClosedShadowRoot: element => element.shadowRoot || closedRoots.get(element) || null } };
  const context = vm.createContext({ document, chrome, Date: clock, getComputedStyle: element => ({ visibility: 'visible', opacity: '1', display: 'block', ...element.computedStyle }), window: { getSelection() { return { rangeCount: 0 }; } } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../content/targetTracker.js'), 'utf8'), context);
  return { tracker: vm.runInContext('targetTracker', context), document, listeners };
}
const setup = () => setupWithDocument().tracker;
function input({ controls = false } = {}) {
  return { tagName: 'TEXTAREA', type: 'textarea', isConnected: true,
    matches: () => false, getBoundingClientRect: () => ({ width: 120, height: 40 }),
    selectionStart: 3, selectionEnd: 5, selectionDirection: 'backward',
    closest: () => controls ? {} : null,
    focus(options) { this.focusOptions = options; this.selectionStart = this.selectionEnd = 0; },
    setSelectionRange(start, end, direction) { Object.assign(this, { selectionStart: start, selectionEnd: end, selectionDirection: direction }); }
  };
}
test('controls do not replace the remembered editor or selection', () => {
  const tracker = setup(); const editor = input();
  tracker.capture(editor); tracker.capture(input({ controls: true }));
  assert.equal(tracker.getTarget(), editor);
  tracker.restore(editor);
  assert.equal(editor.selectionStart, 3); assert.equal(editor.selectionEnd, 5);
  assert.equal(editor.selectionDirection, 'backward');
  assert.equal(editor.focusOptions.preventScroll, true);
});
test('a rejected page control invalidates the old target through floating-panel focus', () => {
  const tracker = setup(); const editor = input();
  const rejected = { ...input(), tagName: 'INPUT', type: 'date' };
  tracker.capture(editor); tracker.capture(rejected);
  assert.equal(tracker.element, rejected); assert.equal(tracker.getTarget(), null);
  assert.equal(tracker.selection, null);
  tracker.capture(input({ controls: true }));
  assert.equal(tracker.element, rejected); assert.equal(tracker.getTarget(), null);
  tracker.capture(editor); assert.equal(tracker.getTarget(), editor);
});
test('background caret updates preserve selection without making an old frame latest again', () => {
  let tick = 1;
  const { tracker, document, listeners } = setupWithDocument({ clock: { now: () => tick++ } });
  const editor = input(); tracker.capture(editor); const selectedAt = tracker.changedAt;
  document.hasFocus = () => false; document.activeElement = editor;
  editor.selectionStart = editor.selectionEnd = 9;
  listeners.keyup({ target: editor });
  assert.equal(tracker.selection.start, 9); assert.equal(tracker.changedAt, selectedAt);
  document.activeElement = input(); listeners.selectionchange();
  assert.equal(tracker.element, editor); assert.equal(tracker.changedAt, selectedAt);
});
test('removed or read-only targets are invalidated', () => {
  const tracker = setup(); const editor = input();
  tracker.capture(editor); editor.isConnected = false; assert.equal(tracker.getTarget(), null);
  editor.isConnected = true; editor.readOnly = true; assert.equal(tracker.getTarget(), null);
});

test('invisible and inherited-disabled targets are invalidated before typing', () => {
  for (const change of [
    editor => { editor.matches = selector => selector === ':disabled'; },
    editor => { editor.computedStyle = { visibility: 'hidden' }; },
    editor => { editor.parentElement = { computedStyle: { opacity: '0' } }; },
    editor => { editor.parentElement = { computedStyle: { contentVisibility: 'hidden' } }; },
  ]) {
    const tracker = setup(); const editor = input(); tracker.capture(editor);
    change(editor); assert.equal(tracker.getTarget(), null);
  }
});

test('focus inside open shadow roots is followed to the field', () => {
  const { tracker, document } = setupWithDocument(); const editor = input();
  document.activeElement = { shadowRoot: { activeElement: { shadowRoot: { activeElement: editor } } } };
  assert.equal(tracker.activeElement(), editor);
});

test('focus inside a closed shadow root is followed to the field', () => {
  const editor = input(); const host = {};
  const { tracker, document, listeners } = setupWithDocument({ closedRoots: new Map([[host, { activeElement: editor }]]) });
  document.activeElement = host;
  assert.equal(tracker.activeElement(), editor);
  // Events from a closed root reach the document with only the host in their path.
  listeners.focusin({ composedPath: () => [host], target: host });
  assert.equal(tracker.getTarget(), editor);
});

test('hidden input surfaces of terminals and code editors count as visible editors', () => {
  for (const surface of ['.xterm', '.ace_editor']) {
    const tracker = setup(); const shown = { getBoundingClientRect: () => ({ width: 300, height: 200 }) };
    const textarea = Object.assign(input(), { getBoundingClientRect: () => ({ width: 0, height: 0 }), computedStyle: { opacity: '0' },
      closest: selector => selector.split(', ').includes(surface) ? shown : null });
    textarea.parentElement = shown;
    tracker.capture(textarea);
    assert.equal(tracker.getTarget(), textarea, surface);
  }
  const tracker = setup(); const hidden = Object.assign(input(), { getBoundingClientRect: () => ({ width: 0, height: 0 }) });
  tracker.capture(hidden); assert.equal(tracker.getTarget(), null);
});

test('controls inside the panel shadow root are never remembered', () => {
  const tracker = setup(); const editor = input();
  const panel = { closest: selector => selector === '#paste-typer-floating-ui' ? panel : null, getRootNode: () => ({}) };
  const control = Object.assign(input(), { getRootNode: () => ({ host: panel }) });
  tracker.capture(editor); tracker.capture(control);
  assert.equal(tracker.getTarget(), editor);
});

test('a hidden shadow host invalidates the field inside it', () => {
  const tracker = setup(); const editor = input(); tracker.capture(editor);
  editor.parentNode = { host: { computedStyle: { display: 'none' } } };
  assert.equal(tracker.getTarget(), null);
});
