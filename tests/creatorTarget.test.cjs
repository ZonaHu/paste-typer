const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function setup(base = 'original') {
  const document = new EventTarget();
  const window = new EventTarget();
  window.top = window;
  const location = { href: 'https://example.test/form' };
  const field = Object.assign(new EventTarget(), {
    value: base, tagName: 'TEXTAREA', type: 'textarea', isConnected: true,
    id: 'script', maxLength: -1, selectionStart: 1, selectionEnd: 3,
    getAttribute: () => null,
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  });
  document.activeElement = field;
  document.createElement = () => ({});
  const targetTracker = { activeElement: () => document.activeElement,
    isEditable: el => el.isConnected && !el.readOnly, _closest: () => null };
  const hooks = {}, keys = [], pasteTyper = {};
  class StandardInputAdapter {
    constructor(accepts) { this.accepts = accepts; }
    simulateBackspace(el) { return this.typeCharacter(el, ''); }
    async typeCharacter(el, char) {
      await hooks.beforeKey?.(char);
      if (!this.accepts(el) || hooks.reject) return { success: false, error: 'Key rejected' };
      keys.push(char);
      const start = el.selectionStart;
      el.value = el.value.slice(0, start) + char + el.value.slice(el.selectionEnd);
      el.setSelectionRange(start + char.length, start + char.length);
      el.dispatchEvent(new Event('input'));
      return { success: true };
    }
  }
  const onConnect = [];
  const chrome = { runtime: { id: 'test', getURL: name => 'chrome-extension://test/' + name,
    onConnect: { addListener: fn => onConnect.push(fn) } } };
  const PTCreatorTiming = { plan: text => ({ steps: Array.from(text, char => ({ char, dueMs: 0 })), cueIndex: 0 }) };
  const ctx = vm.createContext({ chrome, pasteTyper, document, location, window, performance,
    AbortController, setTimeout, clearTimeout, StandardInputAdapter, targetTracker, PTCreatorTiming });
  vm.runInContext(source('content/graphemes.js'), ctx);
  for (let i = 0; i < 2; i++) vm.runInContext(source('creator/target.js'), ctx);
  assert.equal(onConnect.length, 1, 'repeat injection must not add a second listener');
  function connect(url = 'chrome-extension://test/creator/panel.html#23') {
    const replies = [];
    const port = { name: 'pt-creator', sender: { id: 'test', url }, replies,
      postMessage: msg => replies.push(msg),
      onMessage: { addListener: fn => { port.send = fn; } },
      onDisconnect: { addListener: fn => { port.disconnect = fn; } } };
    onConnect[0](port);
    return port;
  }
  const port = connect();
  function click(el = field, trusted = true) {
    const event = Object.assign(new Event('click', { cancelable: true }), { detail: 1, button: 0, composedPath: () => [el] });
    Object.defineProperty(event, 'isTrusted', { value: trusted });
    return window.dispatchEvent(event);
  }
  const pick = () => { port.send({ type: 'pick' }); click(); };
  const prepare = (text, id = 1) => port.send({ type: 'prepare', text, id });
  const play = (id = 1, zeroEpochMs = 0) => port.send({ type: 'play', id, zeroEpochMs });
  return { field, document, window, location, pasteTyper, keys, hooks, connect, port, click, pick, prepare, play };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const terminal = (s, type) => {
  const reply = s.port.replies.at(-1);
  assert.equal(reply.type, type, reply.message);
  return reply;
};

test('Creator pins a pointer-picked eligible target from its own panel only', () => {
  const s = setup();
  assert.equal(s.connect('https://example.test/creator/panel.html').send, undefined);
  s.port.send({ type: 'pick' });
  terminal(s, 'armed');
  assert.equal(s.click(s.field, false), true);
  assert.equal(s.port.replies.length, 1);
  let activated = false;
  s.window.addEventListener('click', () => { activated = true; });
  assert.equal(s.click({ tagName: 'INPUT', type: 'password' }), false);
  assert.equal(activated, false, 'the picker consumes the click before the page can activate the control');
  terminal(s, 'pickCancelled');
  s.prepare('x');
  terminal(s, 'error');
  s.pick();
  assert.equal(terminal(s, 'selected').label, 'script');
});

test('the top-frame picker cue is removed when a child frame wins the pick', () => {
  const s = setup();
  let cue;
  s.document.documentElement = { append: node => { cue = node; } };
  s.document.createElement = () => ({ style: {}, setAttribute() {}, remove() { cue = null; } });
  s.port.send({ type: 'pick' });
  terminal(s, 'armed');
  assert.match(cue.textContent, /Esc to cancel/);
  s.port.disconnect();
  assert.equal(cue, null);
});

test('takes append after selected original content and retake only the verified suffix', async () => {
  const s = setup();
  s.pick();
  for (const text of ['abc', 'xy']) {
    s.prepare(text);
    await tick();
    terminal(s, 'ready');
    const run = s.pasteTyper.creatorRun;
    s.play();
    await run.done;
    terminal(s, 'complete');
    assert.equal(s.field.value, 'original' + text);
  }
  assert.deepEqual(s.keys, ['a', 'b', 'c', '', 'x', 'y']);
  s.field.dispatchEvent(new Event('input')); // The page took ownership, even of identical text.
  s.prepare('z');
  await tick();
  terminal(s, 'error');
  assert.equal(s.field.value, 'originalxy');
});

test('a prior suffix cannot delete part of the original grapheme on retake', async () => {
  const s = setup('e');
  s.pick();
  s.prepare('\u0301x');
  const first = s.pasteTyper.creatorRun;
  await tick();
  s.play();
  await first.done;
  s.prepare('again');
  await tick();
  terminal(s, 'error');
  assert.equal(s.field.value, 'e\u0301x');
  assert.equal(s.keys.includes(''), false);
});

test('a moved caret and a rejected key stop editing without redirecting or clearing', async () => {
  const s = setup();
  s.pick();
  s.field.setSelectionRange(0, 0);
  s.prepare('oops');
  await tick();
  terminal(s, 'error');
  s.pick();
  s.prepare('abc');
  await tick();
  terminal(s, 'ready');
  s.hooks.reject = true;
  const run = s.pasteTyper.creatorRun;
  s.play();
  await run.done;
  terminal(s, 'error');
  assert.deepEqual(s.keys, []);
  assert.equal(s.field.value, 'original');
});

test('stop and disconnect invalidate an in-flight adapter before its native write', async () => {
  for (const action of ['stop', 'disconnect']) {
    const s = setup();
    s.pick();
    s.prepare('abc');
    await tick();
    const run = s.pasteTyper.creatorRun;
    let entered, release;
    const entering = new Promise(resolve => { entered = resolve; });
    s.hooks.beforeKey = () => { entered(); return new Promise(resolve => { release = resolve; }); };
    s.play();
    await entering;
    if (action === 'stop') s.port.send({ type: 'stop' });
    else s.port.disconnect();
    assert.equal(s.pasteTyper.creatorRun, run);
    release();
    await run.done;
    terminal(s, action === 'stop' ? 'stopped' : 'ready');
    assert.equal(s.pasteTyper.creatorRun, null);
    assert.deepEqual(s.keys, []);
  }
});

test('a router stop, tab hiding, and SPA navigation also cancel a prepared take', async () => {
  for (const action of ['stop', 'hidden', 'navigate']) {
    const s = setup();
    s.pick();
    s.prepare('abc');
    await tick();
    const run = s.pasteTyper.creatorRun;
    if (action === 'stop') run.stop();
    if (action === 'hidden') { s.document.hidden = true; s.document.dispatchEvent(new Event('visibilitychange')); }
    if (action === 'navigate') { s.location.href += '#new'; s.window.dispatchEvent(new Event('hashchange')); }
    await run.done;
    terminal(s, action === 'navigate' ? 'lost' : 'stopped');
    assert.equal(s.keys.length, 0);
    s.play();
    terminal(s, 'error');
  }
});

test('an intercepted edit followed by page undo cannot authorize erasing a partial take', async () => {
  const s = setup();
  s.pick();
  s.prepare('ab');
  await tick();
  const run = s.pasteTyper.creatorRun;
  s.hooks.beforeKey = char => {
    if (char !== 'b') return;
    const before = s.field.value;
    s.field.value += 'page edit';
    s.field.dispatchEvent(new Event('input'));
    s.field.value = before;
    s.hooks.reject = true;
  };
  s.play();
  await run.done;
  terminal(s, 'error');
  s.hooks.reject = false;
  s.prepare('retake');
  await tick();
  terminal(s, 'error');
  assert.equal(s.field.value, 'originala');
  assert.deepEqual(s.keys, ['a']);
});

test('stop and Escape on the page remain available after typing until the narration finishes', async () => {
  for (const action of ['finish', 'Escape', 'stop', 'hidden']) {
    const s = setup();
    s.pick();
    s.prepare('ab');
    await tick();
    const run = s.pasteTyper.creatorRun;
    s.play();
    await run.done;
    terminal(s, 'complete');
    assert.equal(s.pasteTyper.creatorRun, run);
    if (action === 'Escape') {
      const escape = Object.assign(new Event('keydown'), { key: 'Escape' });
      Object.defineProperty(escape, 'isTrusted', { value: true });
      s.document.dispatchEvent(escape);
    } else if (action === 'hidden') {
      s.document.hidden = true;
      s.document.dispatchEvent(new Event('visibilitychange'));
    } else s.port.send({ type: action, id: 1 });
    assert.equal(s.pasteTyper.creatorRun, null);
    assert.equal(terminal(s, action === 'finish' ? 'complete' : 'stopped').id, 1);
    assert.equal(s.field.value, 'originalab');
  }
});
