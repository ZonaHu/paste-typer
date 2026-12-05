// Run with PT_TEST_DEPS pointing at a directory containing playwright.
// Uses a disposable extension copy and Chrome profile, never personal state.
// Fields that reformat what a person types (masks, case, separators) must get
// the same result a person would; letters, digits and passwords stay strict.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium } = require(path.join(process.env.PT_TEST_DEPS, 'node_modules/playwright'));
const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-typer-formatted-'));
const extension = path.join(scratch, 'extension');
fs.mkdirSync(extension);
for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
  if (entry.isFile() && /\.(js|html|json|png)$/.test(entry.name)) {
    fs.copyFileSync(path.join(root, entry.name), path.join(extension, entry.name));
  }
}
fs.cpSync(path.join(root, 'content'), path.join(extension, 'content'), { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json')));
manifest.host_permissions = ['http://127.0.0.1/*']; // Disposable fixture only.
fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest));

const fields = `
<input id="phone"><input id="upper"><input id="digits"><input id="pw" type="password">
<input id="keymask"><input id="num" type="number"><input id="date" type="date">
<input id="max" maxlength="5"><textarea id="notes"></textarea><input id="other" value="UNTOUCHED">
<script>
  // Input-event mask, like IMask or Cleave: rebuild (ddd) ddd-dddd from digits.
  phone.addEventListener('input', () => {
    const d = phone.value.replace(/\\D/g, '').slice(0, 10);
    phone.value = !d ? '' : '(' + d.slice(0, 3) + (d.length > 3 ? ') ' + d.slice(3, 6) : '') + (d.length > 6 ? '-' + d.slice(6) : '');
    phone.setSelectionRange(phone.value.length, phone.value.length);
  });
  upper.addEventListener('input', () => {
    const caret = upper.selectionStart; upper.value = upper.value.toUpperCase(); upper.setSelectionRange(caret, caret);
  });
  digits.addEventListener('input', () => { digits.value = digits.value.replace(/\\D/g, ''); });
  pw.addEventListener('input', () => { pw.value = pw.value.replace(/\\D/g, ''); });
  // Keydown mask with placeholders, like Inputmask: fill the next slot itself.
  const template = '(___) ___-____';
  keymask.addEventListener('focus', () => { if (!keymask.value) keymask.value = template; keymask.setSelectionRange(0, 0); });
  keymask.addEventListener('keydown', event => {
    if (event.key.length !== 1) return;
    event.preventDefault();
    if (!/\\d/.test(event.key)) return;
    const slot = keymask.value.indexOf('_');
    if (slot < 0) return;
    keymask.value = keymask.value.slice(0, slot) + event.key + keymask.value.slice(slot + 1);
    keymask.setSelectionRange(slot + 1, slot + 1);
  });
  window.backspaces = 0;
  notes.addEventListener('keydown', event => { if (event.key === 'Backspace') window.backspaces++; });
</script>`;
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  if (req.url === '/editable-body') { res.end('<body contenteditable="true">start</body>'); return; }
  res.end(fields);
});

(async () => {
  let context;
  const failures = [];
  const check = async (name, run) => {
    try { await run(); console.log('PASS ' + name); }
    catch (error) { failures.push(name); console.error('FAIL ' + name + ': ' + error.message); }
  };
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
      headless: true, channel: 'chrome', ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging']
    });
    const cdp = await context.browser().newBrowserCDPSession();
    await cdp.send('Extensions.loadUnpacked', { path: extension });
    const worker = () => context.serviceWorkers()[0] || context.waitForEvent('serviceworker');
    const page = await context.newPage();
    const url = `http://127.0.0.1:${server.address().port}`;
    const tabId = async () => (await worker()).evaluate(async () => (await chrome.tabs.query({})).find(t => t.url?.startsWith('http://127.0.0.1:')).id);
    const route = async message => (await worker()).evaluate(async ({ tabId, message }) => {
      await frameRouter.prepare(tabId);
      return frameRouter.route(tabId, message, 0);
    }, { tabId: await tabId(), message });
    const type = async (selector, text, typoChance = 0, path = '/') => {
      await page.goto(url + path);
      await page.click(selector);
      // Deterministic engine in the content script's own world: no random
      // pauses, and every eligible character gets its first neighbouring typo.
      await route({ action: 'getTypingProgress' });
      await (await worker()).evaluate(async tabId => chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] }, world: 'ISOLATED',
        func: () => { pasteTyper.pauseChance = 0; Math.random = () => 0; }
      }), await tabId());
      let response;
      try { response = await route({ action: 'startTyping', text, speed: 1, typoChance, targetElement: true }); }
      catch (error) { response = { success: false, error: error.message }; }
      if (response?.success === false) return { error: response.error, position: 0 };
      for (let count = 0; count < 300; count++) {
        const state = await route({ action: 'getTypingProgress' });
        if (!state.isTyping) return state;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error('Typing timed out');
    };
    const value = selector => page.locator(selector).inputValue();
    const untouched = async () => assert.equal(await value('#other'), 'UNTOUCHED');

    await check('input mask formats digits like a person typing', async () => {
      const result = await type('#phone', '5551234567');
      assert.equal(result.error, null); assert.equal(await value('#phone'), '(555) 123-4567');
    });
    await check('input mask accepts an already formatted source', async () => {
      const result = await type('#phone', '(555) 123-4567');
      assert.equal(result.error, null); assert.equal(await value('#phone'), '(555) 123-4567');
    });
    await check('uppercasing field keeps typing', async () => {
      const result = await type('#upper', 'k1a 0b1');
      assert.equal(result.error, null); assert.equal(await value('#upper'), 'K1A 0B1');
    });
    await check('field that drops separators keeps typing', async () => {
      const result = await type('#digits', '1234-5678');
      assert.equal(result.error, null); assert.equal(await value('#digits'), '12345678');
    });
    await check('keydown mask with placeholders fills its slots', async () => {
      const result = await type('#keymask', '5551234567');
      assert.equal(result.error, null); assert.equal(await value('#keymask'), '(555) 123-4567');
    });
    await check('dropped letters still stop typing and keep the position', async () => {
      const result = await type('#digits', '12ab34');
      assert.match(result.error || '', /changed|rejected/i);
      assert.equal(result.position, 2); assert.equal(await value('#digits'), '12');
    });
    await check('password fields stay strict about any page change', async () => {
      const result = await type('#pw', '12-34');
      assert.match(result.error || '', /changed|rejected/i);
      assert.equal(result.position, 2); assert.equal(await value('#pw'), '12');
    });
    await check('single-line fields are typed without simulated typos', async () => {
      const result = await type('#phone', '5551234567', 1);
      assert.equal(result.error, null); assert.equal(await value('#phone'), '(555) 123-4567');
    });
    await check('multi-line fields still simulate typos', async () => {
      const result = await type('#notes', 'abcdefgh', 1);
      assert.equal(result.error, null); assert.equal(await value('#notes'), 'abcdefgh');
      assert.ok(await page.evaluate(() => window.backspaces) > 0, 'expected at least one simulated typo');
    });
    await check('number fields receive the text', async () => {
      const result = await type('#num', '12345');
      assert.equal(result.error, null); assert.equal(await value('#num'), '12345'); await untouched();
    });
    await check('unsupported focused field never redirects typing elsewhere', async () => {
      const result = await type('#date', '20261203');
      assert.match(result.error || '', /can't type into this kind of field/i);
      await untouched();
      for (const selector of ['#phone', '#upper', '#digits', '#max', '#notes']) assert.equal(await value(selector), '');
    });
    await check('maxlength stops at the limit with a clear error', async () => {
      const result = await type('#max', '1234567');
      assert.match(result.error || '', /at most 5 characters/);
      assert.equal(result.position, 5); assert.equal(await value('#max'), '12345');
    });
    await check('status label never becomes part of an editable document', async () => {
      const result = await type('body', 'XYZ', 0, '/editable-body');
      assert.equal(result.error, null);
      assert.ok(!(await page.locator('body').innerHTML()).includes('Paste Typer Active'));
    });
  } finally {
    await context?.close();
    server.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  if (failures.length) { console.error(`${failures.length} failed`); process.exit(1); }
})().catch(error => { console.error(error); process.exit(1); });
