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
  if (req.url.startsWith('/feedback')) {
    const child = 'http://localhost:' + server.address().port + '/comment?editor-private';
    const comment = req.url.startsWith('/feedback-denied') ? child.replace('localhost', 'denied.localhost') : child;
    res.end(`<label>Neighbour <input value="keep"></label><div id="widget"></div><script>
      document.querySelector('#widget').attachShadow({mode:'open'}).innerHTML =
        '<iframe title="Comment" src="${comment}"></iframe><iframe title="Other" src="${child}"></iframe>';
    </script>`);
    return;
  }
  if (req.url.startsWith('/comment')) {
    res.end(`<label>Feedback <textarea></textarea></label><script>
      if (self !== top) document.querySelector('textarea').addEventListener('keydown', e => {
        if (e.key === 'Enter') e.preventDefault();
      });
    </script>`);
    return;
  }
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
    const isExtensionWorker = worker => worker.url() === `chrome-extension://${id}/background.js`;
    const worker = context.serviceWorkers().find(isExtensionWorker) ||
      await context.waitForEvent('serviceworker', { predicate: isExtensionWorker });
    const tabId = await worker.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url === url).id, page.url());
    // A separate popup window leaves the fixture selected in its own window.
    const opening = context.waitForEvent('page');
    await worker.evaluate(url => chrome.windows.create({ url, type: 'popup' }), `chrome-extension://${id}/popup.html`);
    const popup = await opening;
    await popup.waitForLoadState();
    await popup.evaluate(id => { chrome.tabs.query = async () => [{ id }]; }, tabId);
    const button = popup.getByRole('button', { name: 'Check editor', exact: true });
    const report = popup.locator('#checkReport');
    async function check(target, tab = page) {
      await tab.bringToFront();
      // A recently navigated frame may remember its textarea while Chrome
      // still focuses the sibling. Establish the browser focus chain first.
      const element = await target.elementHandle();
      const frame = await element.ownerFrame();
      await element.dispose();
      const containingFrame = frame.parentFrame() && await frame.frameElement();
      if (containingFrame) await containingFrame.focus();
      await target.click();
      if (containingFrame) {
        assert.equal(await containingFrame.evaluate(el => el.getRootNode().activeElement === el), true);
        assert.equal(await target.evaluate(el => el.ownerDocument.activeElement === el), true);
        await containingFrame.dispose();
      }
      await button.click();
      await popup.locator('#checkEditor:enabled').waitFor();
    }
    async function downloadReport() {
      const downloading = popup.waitForEvent('download');
      await report.locator('.pt-check-download').click();
      return fs.readFileSync(await (await downloading).path(), 'utf8');
    }
    const draft = page.locator('#draft');
    await check(draft);
    await report.locator('[data-status="fail"]').waitFor();
    assert.equal(await draft.inputValue(), 'Café\nLine B');
    const repro = await downloadReport();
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
    assert.equal(await report.locator('[data-status="incomplete"]').count(), 1);
    assert.match(await downloadReport(), /Incomplete/i);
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
    assert.equal(await report.locator('[data-status="incomplete"]').count(), 1);
    console.log('PASS selected sibling, change of frame or tab during a check and inaccessible iframe');
    console.log('PASS parent navigation interrupts checks in same-origin and permitted cross-origin editors');
    console.log('PASS popup check, exact diff, report download, occupied and sensitive fields, embedded and single-line editors');

    // Follow the downloaded steps from a fresh tab. Only the embedded editor
    // drops Enter. Going straight to the child URL would produce a false pass.
    async function selectTab(tab) {
      await tab.bringToFront();
      const id = await worker.evaluate(async url =>
        (await chrome.tabs.query({})).find(t => t.url === url).id, tab.url());
      await popup.evaluate(id => { chrome.tabs.query = async () => [{ id }]; }, id);
    }
    const host = await context.newPage();
    await host.goto(origin + '/feedback?host-private#draft');
    const note = 'Select the Comment frame and its Feedback textarea.';
    async function checkFeedback(tab) {
      await selectTab(tab);
      const field = tab.frameLocator('[title=Comment]').locator('textarea');
      await check(field, tab);
      assert.equal(await report.locator('[data-status="fail"]').count(), 1, await report.innerText());
      assert.equal(await field.inputValue(), 'Café🙂Line B');
      assert.equal(await tab.frameLocator('[title=Other]').locator('textarea').inputValue(), '');
      assert.equal(await tab.locator('input').inputValue(), 'keep');
    }
    await checkFeedback(host);
    const defaultReport = await downloadReport();
    assert.ok(!defaultReport.includes('/feedback') && !defaultReport.includes('/comment'));
    await report.locator('.pt-check-options > summary').click();
    await report.locator('.pt-check-include-paths').check();
    await report.locator('.pt-check-field-note').fill(note);
    const replayReport = await downloadReport();
    assert.ok(!/host-private|editor-private|#draft/.test(replayReport));
    assert.ok(replayReport.includes(note) && replayReport.includes('U+000A'));
    const comment = host.frameLocator('[title=Comment]').locator('textarea');
    await comment.fill('');
    await host.evaluate(() => addEventListener('message', event => {
      const shadow = document.querySelector('#widget').shadowRoot;
      if (event.source === shadow.querySelector('[title=Comment]').contentWindow && event.data === 'focus-other') {
        shadow.querySelector('[title=Other]').focus();
      }
    }));
    await comment.evaluate(el => el.addEventListener('input', () => parent.postMessage('focus-other', '*'), { once: true }));
    await check(comment, host);
    assert.equal(await report.locator('[data-status="incomplete"]').count(), 1, await report.innerText());
    assert.ok((await comment.inputValue()).length < 'Café🙂\nLine B'.length);
    assert.equal(await host.frameLocator('[title=Other]').locator('textarea').inputValue(), '');
    const deniedHost = await context.newPage();
    await deniedHost.goto(origin + '/feedback-denied');
    await selectTab(deniedHost);
    const deniedComment = deniedHost.frameLocator('[title=Comment]').locator('textarea');
    await check(deniedComment, deniedHost);
    assert.match(await report.innerText(), /access|unavailable/i);
    assert.equal(await report.locator('.pt-check-download').count(), 0);
    assert.equal(await deniedComment.inputValue(), '');
    assert.equal(await deniedHost.frameLocator('[title=Other]').locator('textarea').inputValue(), '');
    const replay = await context.newPage();
    const hostLink = replayReport.match(/^Host page — (.+)$/m)[1];
    assert.equal(hostLink, origin + '/feedback');
    await replay.goto(hostLink);
    await checkFeedback(replay);
    assert.match(await downloadReport(), /U\+000A/);
    await replay.goto(replayReport.match(/^Editor frame — (.+)$/m)[1]);
    await selectTab(replay);
    await check(replay.locator('textarea'), replay);
    assert.equal(await report.locator('[data-status="pass"]').count(), 1);
    console.log('PASS downloaded report reproduces a missing Enter in the selected cross-origin shadow iframe from a fresh tab');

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
