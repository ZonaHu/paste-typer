// PT_TEST_DEPS points at the same Playwright install as the other Chrome suites.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(path.join(process.env.PT_TEST_DEPS, 'node_modules/playwright'));

const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-typer-editor-qa-'));
const extension = path.join(scratch, 'extension');
fs.mkdirSync(extension);
for (const name of fs.readdirSync(root)) {
  if (['content', 'qa', 'rows'].includes(name) || /\.(js|html|json|png)$/.test(name)) {
    fs.cpSync(path.join(root, name), path.join(extension, name), { recursive: true });
  }
}
const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json')));
manifest.host_permissions = ['http://127.0.0.1/*', 'http://localhost/*'];
fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(req.url.startsWith('/embedded') ? '<textarea></textarea>' : `
    <textarea id="draft"></textarea><input id="regular"><input type="password">
    <iframe src="/embedded"></iframe>
    <script>draft.addEventListener('input', () => { draft.value = draft.value.replaceAll('🙂',''); });</script>`);
});

(async () => {
  let context;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    context = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
      headless: true, channel: 'chrome', ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging']
    });
    context.setDefaultTimeout(5000);
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });
    const page = context.pages()[0];
    await page.goto(origin + '/?private-fixture-parameter');
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const tabId = await worker.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url === url).id, page.url());
    // A separate popup window leaves the fixture selected in its own window.
    const opening = context.waitForEvent('page');
    await worker.evaluate(url => chrome.windows.create({ url, type: 'popup' }), `chrome-extension://${id}/popup.html`);
    const popup = await opening;
    await popup.waitForLoadState();
    await popup.evaluate(id => { chrome.tabs.query = async () => [{ id }]; }, tabId);
    const button = popup.getByRole('button', { name: 'Check editor', exact: true });
    const report = popup.locator('#checkReport');
    async function check(target) {
      await page.bringToFront();
      await target.click();
      await button.click();
      await popup.locator('#checkEditor:enabled').waitFor();
    }
    const draft = page.locator('#draft');
    await check(draft);
    await report.locator('[data-status="fail"]').waitFor();
    assert.equal(await draft.inputValue(), 'Café\nLine B');
    const downloading = popup.waitForEvent('download');
    await report.locator('.pt-check-download').click();
    const file = await downloading;
    const repro = fs.readFileSync(await file.path(), 'utf8');
    assert.match(repro, /Check editor/);
    assert.match(repro, /🙂/);
    assert.ok(repro.includes(origin));
    assert.ok(!repro.includes('private-fixture-parameter'));
    await check(draft);
    assert.match(await report.innerText(), /empty/i);
    assert.equal(await draft.inputValue(), 'Café\nLine B');
    assert.equal(await report.locator('.pt-check-download').count(), 0);

    await check(page.locator('input[type=password]'));
    assert.equal(await page.locator('input[type=password]').inputValue(), '');
    assert.equal(await report.locator('[data-status]').count(), 0);
    const embedded = page.frameLocator('iframe:first-of-type').locator('textarea');
    await check(embedded);
    assert.equal(await report.locator('[data-status="pass"]').count(), 1, await report.innerText());
    assert.equal(await embedded.inputValue(), 'Café🙂\nLine B');
    assert.equal(await page.locator('#regular').inputValue(), '');
    await check(page.locator('#regular'));
    assert.equal(await report.locator('[data-status="pass"]').count(), 1, await report.innerText());
    assert.equal(await page.locator('#regular').inputValue(), 'Café🙂 Line B');
    await embedded.fill('');
    await embedded.evaluate(el => el.addEventListener('input', () => {
      parent.history.pushState(null, '', '/another-draft');
    }, { once: true }));
    await check(embedded);
    assert.match(await report.innerText(), /interrupt|changed|stopped/i);
    assert.ok((await embedded.inputValue()).length < 'Café🙂\nLine B'.length);
    assert.equal(await report.locator('.pt-check-download').count(), 0);
    const foreignUrl = 'http://localhost:' + server.address().port + '/embedded';
    const navigated = page.waitForEvent('framenavigated', { predicate: frame => frame.url() === foreignUrl });
    await page.locator('iframe').evaluate((frame, url) => { frame.src = url; }, foreignUrl);
    await navigated;
    await check(embedded);
    assert.equal(await report.locator('[data-status="pass"]').count(), 1, await report.innerText());
    await embedded.fill('');
    await page.evaluate(() => addEventListener('message', event => {
      if (event.source === document.querySelector('iframe').contentWindow && event.data === 'next') {
        history.pushState(null, '', '/new-document-route');
      }
    }, { once: true }));
    await embedded.evaluate(el => el.addEventListener('input', () => parent.postMessage('next', '*'), { once: true }));
    await check(embedded);
    assert.match(await report.innerText(), /interrupt|changed|stopped/i);
    assert.ok((await embedded.inputValue()).length < 'Café🙂\nLine B'.length);
    // Sibling frames retain their local active element when the popup opens.
    // Give both frames identical URLs and check the selected sibling alone.
    await page.evaluate(url => {
      const sibling = document.createElement('iframe');
      sibling.id = 'sibling'; sibling.src = url;
      document.body.append(sibling);
    }, foreignUrl);
    const sibling = page.frameLocator('#sibling').locator('textarea');
    await embedded.fill('');
    await check(sibling);
    assert.equal(await report.locator('[data-status="pass"]').count(), 1, await report.innerText());
    assert.equal(await embedded.inputValue(), '');
    assert.equal(await sibling.inputValue(), 'Café🙂\nLine B');
    // Switch to a sibling during input while the original frame can still
    // remember its field as active. Neither field should receive later edits.
    await sibling.fill('');
    await page.evaluate(() => addEventListener('message', event => {
      if (event.source === document.querySelector('#sibling').contentWindow && event.data === 'change-focus') {
        document.querySelector('iframe').focus();
      }
    }, { once: true }));
    await sibling.evaluate(el => el.addEventListener('input', () => parent.postMessage('change-focus', '*'), { once: true }));
    await check(sibling);
    assert.match(await report.innerText(), /interrupt|changed|stopped/i);
    assert.ok((await sibling.inputValue()).length < 'Café🙂\nLine B'.length);
    assert.equal(await embedded.inputValue(), '');
    // The host permission for localhost excludes subdomains.
    const deniedUrl = 'http://denied.localhost:' + server.address().port + '/embedded';
    const deniedNavigation = page.waitForEvent('framenavigated', { predicate: frame => frame.url() === deniedUrl });
    await page.locator('#sibling').evaluate((frame, url) => { frame.src = url; }, deniedUrl);
    await deniedNavigation;
    await check(sibling);
    assert.match(await report.innerText(), /access|unavailable/i);
    assert.equal(await sibling.inputValue(), '');
    assert.equal(await embedded.inputValue(), '');
    const otherTab = await worker.evaluate(async id => {
      const { windowId } = await chrome.tabs.get(id);
      return (await chrome.tabs.create({ windowId, active: false, url: 'about:blank' })).id;
    }, tabId);
    await page.exposeFunction('switchTestTab', () => worker.evaluate(id => chrome.tabs.update(id, { active: true }), otherTab));
    await embedded.evaluate(el => el.addEventListener('input', () => window.switchTestTab(), { once: true }));
    await check(embedded);
    assert.match(await report.innerText(), /interrupt|changed|stopped/i);
    assert.ok((await embedded.inputValue()).length < 'Café🙂\nLine B'.length);
    assert.equal(await report.locator('.pt-check-download').count(), 0);
    console.log('PASS selected sibling, change of frame or tab during a check and inaccessible iframe');
    console.log('PASS parent navigation interrupts checks in same-origin and permitted cross-origin editors');
    console.log('PASS popup check, exact diff, report download, occupied and sensitive fields, embedded and single-line editors');

    const opened = context.waitForEvent('page');
    await popup.getByRole('link', { name: 'Try the demo' }).click();
    const demo = await opened;
    for (const [choice, status, value] of [
      ['healthy', 'pass', 'Café🙂\nLine B'],
      ['drop-newline', 'fail', 'Café🙂Line B'],
      ['drop-emoji', 'fail', 'Café\nLine B']
    ]) {
      await demo.locator('#scenario').selectOption(choice);
      await demo.locator('#run-check').click();
      await demo.locator('#report [data-status="' + status + '"]').waitFor();
      assert.equal(await demo.locator('#editor').inputValue(), value);
      assert.ok((await demo.locator('#report .pt-check-verdict').innerText()).length);
    }
    console.log('PASS bundled demo runs all three real editor behaviors');
  } finally {
    await context?.close(); server.close(); fs.rmSync(scratch, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
