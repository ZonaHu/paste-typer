const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

class FakeEvent {
  constructor(type, init = {}) { Object.assign(this, init, { type }); }
  preventDefault() { this.defaultPrevented = true; }
}
function load(names, globals) {
  const context = vm.createContext({ console, setTimeout, KeyboardEvent: FakeEvent, InputEvent: FakeEvent, ...globals });
  for (const name of names) vm.runInContext(fs.readFileSync(path.join(__dirname, '../content', name), 'utf8'), context);
  return context;
}
function terminal({ cancelKeydown = () => false } = {}) {
  const events = [];
  const textarea = { tagName: 'TEXTAREA', classList: { contains: name => name === 'xterm-helper-textarea' },
    closest: selector => selector === '.xterm' ? {} : null, focus() {},
    dispatchEvent(event) { events.push(event); if (event.type === 'keydown' && cancelKeydown(event)) event.preventDefault(); return !event.defaultPrevented; } };
  const context = load(['inputAdapter.js', 'standardInputAdapter.js', 'xtermAdapter.js'], {
    targetTracker: { getTarget: () => textarea, isEditable: () => true, activeElement: () => textarea } });
  return { textarea, events, adapter: vm.runInContext('new XtermAdapter()', context), context };
}
const summary = events => events.map(event => `${event.type}:${event.key ?? event.data}`);

test('xterm: a key the terminal takes in keydown is sent once', async () => {
  const { adapter, textarea, events } = terminal({ cancelKeydown: () => true });
  assert.equal((await adapter.typeCharacter(textarea, 'a')).success, true);
  assert.deepEqual(summary(events), ['keydown:a', 'keyup:a']);
});

test('xterm: other characters follow keypress, then input for text a key cannot carry', async () => {
  const { adapter, textarea, events } = terminal();
  await adapter.typeCharacter(textarea, 'A');
  assert.deepEqual(summary(events), ['keydown:A', 'keypress:A', 'input:A', 'keyup:A']);
  assert.equal(events[1].charCode, 65);
  events.length = 0;
  await adapter.typeCharacter(textarea, '😀');
  assert.deepEqual(summary(events), ['keydown:😀', 'input:😀', 'keyup:😀']);
});

test('xterm: newlines are Enter and corrections are Backspace', async () => {
  const { adapter, textarea, events } = terminal({ cancelKeydown: () => true });
  await adapter.typeCharacter(textarea, '\n');
  await adapter.simulateBackspace(textarea);
  assert.deepEqual(events.filter(event => event.type === 'keydown').map(event => [event.key, event.keyCode]),
    [['Enter', 13], ['Backspace', 8]]);
});

test('xterm: Clear is refused and a terminal that lost focus stops typing', async () => {
  const { adapter, textarea, context } = terminal();
  await assert.rejects(adapter.reset(textarea), /Clear is unavailable in terminals/);
  context.targetTracker.activeElement = () => null;
  assert.equal((await adapter.typeCharacter(textarea, 'a')).success, false);
});

function codeEditor(textarea) {
  const requests = [], attributes = new Map();
  Object.assign(textarea, { tagName: 'TEXTAREA', isConnected: true, focus() {}, getRootNode: () => textarea.root || {},
    setAttribute: (name, value) => attributes.set(name, value), getAttribute: name => attributes.get(name),
    removeAttribute: name => attributes.delete(name) });
  let token = 0;
  const context = load(['inputAdapter.js', 'codeEditorAdapter.js'], {
    crypto: { randomUUID: () => `token-${++token}` }, targetTracker: { getTarget: () => textarea },
    chrome: { runtime: { sendMessage: async request => { requests.push(request); return { success: true }; } } } });
  return { requests, attributes, CodeEditorAdapter: vm.runInContext('CodeEditorAdapter', context),
    adapter: vm.runInContext('new CodeEditorAdapter()', context) };
}

test('Ace and CodeMirror 5 hidden textareas use the code editor bridge; CodeMirror 6 does not', () => {
  const ace = { tagName: 'TEXTAREA', classList: { contains: name => name === 'ace_text-input' }, closest: selector => selector === '.ace_editor' ? {} : null };
  const cm5 = { tagName: 'TEXTAREA', classList: { contains: () => false }, closest: selector => selector === '.CodeMirror' ? {} : null };
  const cm6 = { tagName: 'DIV', classList: { contains: () => false }, closest: selector => selector === '.cm-content' ? {} : null };
  const plain = { tagName: 'TEXTAREA', classList: { contains: () => false }, closest: () => null };
  const { CodeEditorAdapter } = codeEditor({ classList: ace.classList, closest: ace.closest });
  assert.deepEqual([ace, cm5, cm6, plain].map(element => CodeEditorAdapter.detect(element)), [true, true, false, false]);
});

test('code editor operations send one scoped request each and remove the target marker', async () => {
  const textarea = { classList: { contains: name => name === 'ace_text-input' }, closest: selector => selector === '.ace_editor' ? {} : null };
  const { adapter, requests, attributes } = codeEditor(textarea);
  assert.equal((await adapter.getTarget()).element, textarea);
  await adapter.focus(textarea);
  assert.equal((await adapter.typeCharacter(textarea, '\n')).success, true);
  assert.equal((await adapter.simulateBackspace(textarea)).success, true);
  await adapter.reset(textarea);
  assert.deepEqual(requests.map(request => request.operation), ['focus', 'type', 'backspace', 'clear']);
  assert.ok(requests.every(request => request.action === 'ptCodeEditorInput'));
  assert.equal(requests[1].text, '\n');
  assert.equal(new Set(requests.map(request => request.token)).size, 4);
  assert.equal(attributes.size, 0);
});

test('an editor inside web components marks each shadow host for one request, then clears the marks', async () => {
  const mark = () => { const names = new Map(); return { names, setAttribute: (n, v) => names.set(n, v),
    getAttribute: n => names.get(n), removeAttribute: n => names.delete(n) }; };
  const outer = { ...mark(), getRootNode: () => ({}) };
  const inner = { ...mark(), getRootNode: () => ({ host: outer }) };
  const textarea = { classList: { contains: name => name === 'ace_text-input' }, closest: selector => selector === '.ace_editor' ? {} : null,
    root: { host: inner } };
  const { adapter, requests } = codeEditor(textarea);
  const pending = adapter.typeCharacter(textarea, 'a');
  const marks = [inner.names.get('data-paste-typer-host'), outer.names.get('data-paste-typer-host')];
  assert.equal((await pending).success, true);
  assert.deepEqual(marks, [requests[0].token, requests[0].token]);
  assert.equal(inner.names.size + outer.names.size, 0);
});

test('code editor bridge runs only in the sending document, with the same request checks', async () => {
  const listeners = [], injected = [];
  const chrome = { runtime: { onMessage: { addListener: listener => listeners.push(listener) } },
    scripting: { executeScript: async options => { injected.push(options); return [{ result: { success: true } }]; } }, tabs: {} };
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../frameRouter.js'), 'utf8'), vm.createContext({ chrome, URL, Map, Set, console }));
  const sender = { tab: { id: 1 }, documentId: 'selected', url: 'https://editor.test/' };
  const request = { action: 'ptCodeEditorInput', operation: 'type', token: 'unique-target', text: '\n', tabId: 9 };
  for (const [message, origin] of [[request, sender], [{ ...request, text: 'two chars' }, sender],
    [request, { ...sender, documentId: undefined }], [{ ...request, operation: 'route' }, sender]]) {
    for (const listener of listeners) listener(message, origin, () => {});
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(injected.length, 1);
  assert.equal(injected[0].world, 'MAIN');
  assert.equal(injected[0].func.name, 'editCodeEditor');
  assert.deepEqual([...injected[0].target.documentIds], ['selected']);
});
