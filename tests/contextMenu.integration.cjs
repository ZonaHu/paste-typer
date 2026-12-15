// A trusted right-click in Chrome followed by invoking the worker's registered
// listener. Native menu selection and the OS clipboard stay outside this test.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { disposableExtension } = require('./disposableExtension.cjs');

test('Paste as typed text in Chrome', async t => {
  const { context, worker } = await disposableExtension(t, dir => {
    const manifestFile = path.join(dir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile));
    manifest.host_permissions = ['http://127.0.0.1/*'];
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    const file = path.join(dir, 'background.js');
    const code = fs.readFileSync(file, 'utf8')
      .replace('chrome.contextMenus.onClicked.addListener(', '$&globalThis.menuHandler = ')
      .replace('navigator.clipboard.readText()', 'globalThis.testRead()');
    assert.ok(code.includes('globalThis.menuHandler = ') && code.includes('globalThis.testRead()'));
    assert.ok(!code.includes('navigator.clipboard'));
    fs.writeFileSync(file, code);
  });
  const page = await context.newPage();
  const url = 'http://127.0.0.1/menu';
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body: [
    '<input type="search" id="previous" value="keep"><textarea id="field"></textarea>',
    '<iframe srcdoc="<textarea id=field></textarea>"></iframe>',
    '<script>document.addEventListener("contextmenu", e => window.hit = [e.target.id, e.isTrusted])</script>'
  ].join('') }));
  const previous = page.locator('#previous');
  const field = page.locator('#field');
  async function openMenu(text, { nested = false, reject = false } = {}) {
    await page.goto(url);
    await previous.click();
    const target = nested ? page.frames().find(f => f.parentFrame()) : page.mainFrame();
    if (nested) await target.evaluate(() => {
      document.addEventListener('contextmenu', e => window.hit = [e.target.id, e.isTrusted]);
    });
    if (reject) await field.evaluate(el => el.addEventListener('keydown', e => e.preventDefault()));
    await target.locator('#field').click({ button: 'right' });
    assert.deepEqual(await target.evaluate(() => window.hit), ['field', true]);
    return worker.evaluate(async ({ url, text, nested }) => {
      const [tab] = await chrome.tabs.query({ url });
      const tabId = tab.id;
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId }, args: [text], func: value => {
          globalThis.testRead = async () => {
            if (value === null) throw new Error('PRIVATE clipboard failure');
            return value;
          };
          return true;
        }
      });
      if (!result) throw new Error('Missing test clipboard');
      const frameId = nested ? (await frameRouter.frames(tabId)).find(f => f.frameId !== 0).frameId : 0;
      await globalThis.menuHandler({ menuItemId: 'pasteTyper', frameId, editable: true }, tab);
      return { tabId, frameId };
    }, { url, text, nested });
  }

  for (const nested of [false, true]) {
    await t.test(nested ? 'same-origin iframe with saved speed' : 'first use with another input focused', async () => {
      if (nested) await worker.evaluate(() =>
        chrome.storage.local.set({ pasteTyperSettings: { speed: 65, typoChance: 0 } }));
      const text = '你好🌱\nQA';
      const target = await openMenu(text, { nested });
      const frame = nested ? page.frames().find(f => f.parentFrame()) : page.mainFrame();
      await frame.waitForFunction(expected => document.querySelector('#field').value === expected, text);
      const state = await worker.evaluate(async ({ tabId, frameId }) => {
        const [info] = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [frameId] },
          func: () => [pasteTyper.typingSpeed, pasteTyper.typoChance]
        });
        return { settings: info.result, storage: await chrome.storage.local.get(null) };
      }, target);
      assert.deepEqual(state.settings, [nested ? 65 : 10, 0]);
      assert.ok(!JSON.stringify(state.storage).includes('你好'));
      assert.equal(await previous.inputValue(), 'keep');
      if (nested) assert.equal(await field.inputValue(), '');
    });
  }

  for (const [name, value, pattern] of [
    ['empty clipboard', '', /clipboard is empty/i],
    ['clipboard denied', null, /cannot read the clipboard/i],
    ['page rejects key events', 'PRIVATE', /typing stopped/i]
  ]) {
    await t.test(name, async () => {
      await openMenu(value, { reject: value === 'PRIVATE' });
      const alert = page.getByRole('alert');
      await alert.waitFor();
      assert.match(await alert.innerText(), pattern);
      assert.doesNotMatch(await alert.innerText(), /PRIVATE/);
      assert.equal(await field.inputValue(), '');
      assert.equal(await previous.inputValue(), 'keep');
    });
  }
});
