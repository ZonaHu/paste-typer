// Run with PT_TEST_DEPS pointing at the test-only Playwright installation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(path.join(process.env.PT_TEST_DEPS, 'node_modules/playwright'));

const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-typer-row-session-'));
const extension = path.join(scratch, 'extension');
fs.mkdirSync(extension);
for (const name of fs.readdirSync(root)) {
  if (name === 'content' || name === 'rows' || /\.(js|html|json|png)$/.test(name))
    fs.cpSync(path.join(root, name), path.join(extension, name), { recursive: true });
}
const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json')));
manifest.host_permissions = ['http://127.0.0.1/*'];
fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(req.url === '/frame' ? '<input id="child" value="prior">' : `
    <input id="prior" value="abcd">
    <textarea id="mapped" aria-label="Mapped"></textarea><iframe src="/frame"></iframe>
    <script>mapped.addEventListener('beforeinput', e => {
      if (e.inputType === 'insertReplacementText') e.preventDefault();
    });</script>`);
});

(async () => {
  let context;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
      headless: true, channel: 'chrome', ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging']
    });
    context.setDefaultTimeout(6000);
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const page = context.pages()[0];
    const url = 'http://127.0.0.1:' + server.address().port + '/';
    await page.goto(url);
    const tabId = await worker.evaluate(async url => (await chrome.tabs.query({})).find(t => t.url === url).id, url);
    const route = (message, frame) => worker.evaluate(({ tabId, message, frame }) =>
      frameRouter.route(tabId, message, frame), { tabId, message, frame });
    await route({ action: 'getTargetInfo' });
    const child = page.frameLocator('iframe').locator('#child');
    const mapped = page.locator('#mapped');
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${id}/rows/panel.html#${tabId}`);
    await panel.locator('#file').setInputFiles({ name: 'rows.csv', mimeType:'text/csv',
      buffer: Buffer.from('Column\n' + 'x'.repeat(100) + '\nsecond') });
    await panel.locator('#mapping select').selectOption({ label:'Mapped' });
    await panel.locator('#saveMap').click();
    const fill = panel.locator('#fillRow');
    const status = panel.locator('#status');

    await child.focus();
    assert.equal((await route({ action: 'startTyping', text: 'z'.repeat(100), speed: 100, typoChance: 0 })).success, true);
    await fill.click();
    await status.filter({ hasText: 'Another edit is in progress' }).waitFor();
    assert.equal(await mapped.inputValue(), '');

    // A panel Stop cancels only the pending row. A tab Stop also reaches
    // the previous iframe session while job admission is still in progress.
    for (const how of ['panel', 'shortcut']) {
      await worker.evaluate(() => {
        const dispatch = frameRouter.dispatch.bind(frameRouter);
        const held = new Promise(resolve => { globalThis.releaseRow = resolve; });
        frameRouter.dispatch = async (...args) => {
          if (args[1].action === 'fillMappedRow') {
            frameRouter.dispatch = dispatch;
            await held;
          }
          return dispatch(...args);
        };
      });
      await fill.click();
      await panel.locator('#stop').waitFor();
      let stopping;
      if (how === 'panel') await panel.locator('#stop').click();
      else stopping = worker.evaluate(tabId => backgroundService.handleCommand('stop-typing', {id:tabId}), tabId);
      await worker.evaluate(async tabId => {
        const deadline = Date.now() + 3000;
        while (!frameRouter.edits.get(tabId)?.stopped) {
          if (Date.now() >= deadline) throw new Error('Stop did not cancel the pending row.');
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        releaseRow();
      }, tabId);
      await stopping;
      await status.filter({hasText: 'Row stopped'}).waitFor();
      assert.equal((await route({ action: 'getTypingProgress' })).isTyping, how === 'panel');
      assert.equal(await mapped.inputValue(), '');
      assert.equal(await fill.innerText(), 'Fill row 1');
    }

    const prior = page.locator('#prior');
    await prior.evaluate(el => { el.focus(); el.setSelectionRange(1, 3, 'backward'); });
    await route({ action: 'startInputNavigation' });
    assert.equal((await route({ action: 'selectCurrentInput' })).success, true);
    await prior.evaluate(el => el.setSelectionRange(1, 3, 'backward'));
    await fill.click();
    await page.waitForFunction(() => mapped.value.length > 0);
    const childFrame = await worker.evaluate(async tabId =>
      (await frameRouter.frames(tabId)).find(frame => frame.frameId !== 0).frameId, tabId);
    await assert.rejects(route({ action: 'startTyping', text: 'wrong' }, childFrame), /edit|running/i);
    await assert.rejects(route({ action: 'resetTyping' }, childFrame), /edit|running/i);
    await worker.evaluate(tabId => backgroundService.handleCommand('stop-typing', {id: tabId}), tabId);
    const stopped = await mapped.inputValue();
    await status.filter({ hasText: 'Row stopped' }).waitFor();
    assert.equal(await fill.innerText(), 'Fill row 1');
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(await mapped.inputValue(), stopped, 'Stop acknowledged only after the final edit');
    const selection = () => prior.evaluate(el => [document.activeElement.id, el.selectionStart, el.selectionEnd, el.selectionDirection]);
    assert.deepEqual(await selection(), ['prior', 1, 3, 'backward']);
    await fill.click();
    await status.filter({hasText: 'Filled row 1 of 2'}).waitFor();
    assert.equal(await mapped.inputValue(), 'x'.repeat(100));
    assert.deepEqual(await selection(), ['prior', 1, 3, 'backward']);
    assert.equal((await route({ action: 'getActiveElement' })).id, 'prior');

    await child.evaluate(el => { el.focus(); el.setSelectionRange(1, 2); });
    await fill.click();
    await status.filter({hasText: 'Filled row 2 of 2'}).waitFor();
    assert.equal((await route({ action: 'getActiveElement' })).id, 'child');
    assert.deepEqual(await child.evaluate(el => [el.selectionStart, el.selectionEnd]), [1,2]);
    const childValue = await child.inputValue();
    assert.equal((await route({ action: 'startTyping', text: '!', speed: 10, typoChance: 0 })).success, true);
    const childDocument = page.frames().find(frame => frame.url().endsWith('/frame'));
    await childDocument.waitForFunction(expected => document.getElementById('child').value === expected,
      childValue.slice(0,1) + '!' + childValue.slice(2));
    assert.equal(await mapped.inputValue(), 'second');
    console.log('PASS row/iframe edit exclusion, shortcut Stop acknowledgment, same-row retry and selected target/caret restoration');
  } finally {
    await context?.close(); server.close(); fs.rmSync(scratch, { recursive:true, force:true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
