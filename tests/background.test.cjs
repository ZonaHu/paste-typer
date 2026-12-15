const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('context-menu typing uses the saved typo percentage, including zero', async () => {
  let onClick;
  let savedRate;
  const routed = [];
  const chrome = {
    commands: { onCommand: { addListener() {} } },
    contextMenus: {
      onClicked: { addListener(fn) { onClick = fn; } },
      removeAll(callback) { callback(); },
      create() {}
    },
    runtime: { onInstalled: { addListener() {} }, lastError: null },
    tabs: { query: async () => [{ id: 7 }] },
    scripting: { executeScript: async () => [{ result: 'clipboard text' }] },
    storage: { local: { get: async () => ({ pasteTyperSettings: { typoChance: savedRate } }) } }
  };
  const context = vm.createContext({ chrome, console,
    importScripts() {}, frameRouter: { async route(tabId, message, frameId) {
      routed.push({ tabId, message, frameId });
    } } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../content/typoRate.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8'), context);
  for (const rate of [0, 5, 10]) {
    savedRate = String(rate);
    await onClick({ menuItemId: 'pasteTyper', frameId: 3 }, { id: 7 });
    assert.equal(routed.at(-1).message.typoChance, rate / 100);
    assert.equal(routed.at(-1).frameId, 3);
  }
  savedRate = 'invalid';
  await onClick({ menuItemId: 'pasteTyper', frameId: 3 }, { id: 7 });
  assert.equal(routed.at(-1).message.typoChance, 0);
});

test('right click uses the clicked tab, saved speed and actionable feedback without the source', async () => {
  let click, clipboard = 'private source', response = { success: true };
  const notices = [], requests = [];
  const chrome = {
    commands: { onCommand: { addListener() {} } },
    contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    runtime: { onInstalled: { addListener() {} } },
    tabs: { query: async () => [{ id: 99 }] },
    storage: { local: { get: async () => ({ pasteTyperSettings: { speed: '35' } }) } },
    scripting: { async executeScript({ target, args }) {
      assert.equal(target.tabId, 7);
      if (args) { notices.push(args[0]); return [{ result: true }]; }
      if (clipboard === null) throw new Error('denied');
      return [{ result: clipboard }];
    } }
  };
  const context = vm.createContext({ chrome, console, importScripts() {},
    frameRouter: { async route(id, message, frame) { requests.push({ id, message, frame }); return response; } } });
  for (const file of ['content/typoRate.js', 'background.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
  }
  const invoke = () => click({ menuItemId: 'pasteTyper', frameId: 4 }, { id: 7 });
  await invoke();
  assert.equal(requests[0].message.speed, 35);
  assert.equal(requests[0].frame, 4);
  response = { success: false, error: 'rejected private source' };
  await invoke();
  assert.match(notices.at(-1), /field/i);
  clipboard = '';
  await invoke();
  assert.match(notices.at(-1), /empty/i);
  clipboard = null;
  await invoke();
  assert.match(notices.at(-1), /clipboard/i);
  assert.equal(notices.length, 3);
  assert.doesNotMatch(notices.join(' '), /private source/);
  assert.equal(requests.length, 2);
});

test('install and update register only the fixed Google Forms responder URL', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8');
  for (const reason of ['install', 'update']) {
    let install;
    const urls = [];
    const chrome = {
      commands: { onCommand: { addListener() {} } },
      contextMenus: { onClicked: { addListener() {} }, removeAll(done) { done(); }, create() {} },
      runtime: { onInstalled: { addListener(listener) { install = listener; } },
        async setUninstallURL(value) { urls.push(value); } }
    };
    vm.runInNewContext(source, { chrome, console, importScripts() {} });
    await install({ reason });
    assert.deepEqual(urls, ['https://docs.google.com/forms/d/e/1FAIpQLScUSMcjwsqENgNT_7UTTrOK9qDCC8hAjzj4yEua6ZNjcKyEnw/viewform']);
  }
});
