// This tests an unpacked reload, not a Chrome Web Store update or a disabled install.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(process.env.PT_TEST_DEPS, 'node_modules/playwright'));
const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-typer-upgrade-'));
const extension = path.join(scratch, 'extension');
const oldRef = process.env.PT_UPGRADE_OLD_REF || '64198da';
const server = http.createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html');
  response.end('<textarea id="input"></textarea><input id="other" value="UNTOUCHED">');
});
function grantFixtureOrigin() {
  const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json')));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
}
function installCurrentCopy() {
  // Keep the installed directory present. Removing it first makes Chrome
  // disable the unpacked extension instead of exercising a normal reload.
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && /\.(js|html|json|png)$/.test(entry.name)) {
      fs.copyFileSync(path.join(root, entry.name), path.join(extension, entry.name));
    }
  }
  for (const dir of ['content', 'rows', 'qa']) {
    fs.cpSync(path.join(root, dir), path.join(extension, dir), { recursive: true });
  }
  grantFixtureOrigin();
}
(async () => {
  let context;
  try {
    fs.mkdirSync(extension);
    const archive = path.join(scratch, 'previous-version.tar');
    execFileSync('git', ['archive', '--output', archive, oldRef], { cwd: root });
    execFileSync('tar', ['-xf', archive, '-C', extension]);
    grantFixtureOrigin();
    const oldVersion = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'))).version;
    const currentVersion = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'))).version;
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
      headless: true, channel: 'chrome', ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging']
    });
    context.setDefaultTimeout(10000);
    // CDP can initially load unpacked code with Developer mode off, but a
    // normal runtime.reload then leaves it disabled. Mirror the prerequisite
    // of Chrome's Load unpacked UI in this disposable profile only.
    const configuration = await context.newPage();
    await configuration.goto('chrome://extensions/');
    await configuration.evaluate(() => new Promise((resolve, reject) => {
      chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, () =>
        chrome.runtime.lastError ? reject(Error(chrome.runtime.lastError.message)) : resolve());
    }));
    assert.equal(await configuration.evaluate(() => new Promise(resolve =>
      chrome.developerPrivate.getProfileConfiguration(config => resolve(config.inDeveloperMode)))), true);
    await configuration.close();
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });
    let worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    const url = `http://127.0.0.1:${server.address().port}/`;
    await page.goto(url);
    const findTab = target => worker.evaluate(async target =>
      (await chrome.tabs.query({})).find(tab => tab.url === target)?.id, target);
    let tabId = await findTab(url);
    const route = (message, target = tabId) => worker.evaluate(({ tabId, message }) =>
      frameRouter.route(tabId, message, 0), { tabId: target, message });
    const done = async target => {
      for (let attempts = 0; attempts < 100; attempts++) {
        const progress = await route({ action: 'getTypingProgress' }, target);
        if (!progress.isTyping) { assert.equal(progress.error, null); return; }
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      throw new Error('Fixture typing did not complete.');
    };
    await route({ action: 'getTypingProgress' });
    await page.locator('#input').focus();
    await route({ action: 'startTyping', text: 'OLD', speed: 10, typoChance: 0 });
    await done(tabId);
    assert.equal(await page.locator('#input').inputValue(), 'OLD');
    const legacySettings = { text: 'Saved source: café 🧪', speed: '35', typoChance: '5' };
    const waitForSettings = async controls => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const ready = await controls.locator('#textInput').evaluate((element, expected) => {
          const scope = element.getRootNode(), remember = scope.querySelector('#rememberText');
          return element.value === expected.text && scope.querySelector('#speedSlider').value === expected.speed &&
            scope.querySelector('#typoChanceSlider').value === expected.typoChance &&
            (!remember || remember.checked && !remember.disabled);
        }, legacySettings);
        if (ready) return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      const values = await controls.locator('#textInput').evaluate(el => {
        const root = el.getRootNode();
        return { text: el.value, speed: root.querySelector('#speedSlider').value,
          typoChance: root.querySelector('#typoChanceSlider').value, focused: root.activeElement?.id };
      });
      throw new Error('Upgraded UI did not load the fixture settings: ' + JSON.stringify(values));
    };
    await worker.evaluate(settings => chrome.storage.local.set({
      upgradeFixture: 'preserved', pasteTyperSettings: settings
    }), legacySettings);
    const panelPage = await context.newPage();
    await panelPage.goto(url + '?open-panel');
    const panelTabId = await findTab(panelPage.url());
    await route({ action: 'toggleFloatingUI' }, panelTabId);
    const oldPanel = panelPage.locator('#paste-typer-floating-ui');
    await oldPanel.locator('#startTyping').waitFor();
    await waitForSettings(oldPanel);
    // Model a draft that has not been saved to extension storage.
    await oldPanel.locator('#textInput').evaluate(field => { field.value = 'Local panel draft'; });
    await panelPage.locator('#input').fill('Unsaved page work');
    await oldPanel.locator('#textInput').focus();
    const closedPanelPage = await context.newPage();
    await closedPanelPage.goto(url + '?closed-panel');
    const closedPanelId = await findTab(closedPanelPage.url());
    await route({ action: 'toggleFloatingUI' }, closedPanelId);
    const visiblePanel = closedPanelPage.locator('#paste-typer-floating-ui:visible');
    await visiblePanel.locator('#closeBtn').click();
    await visiblePanel.waitFor({ state: 'hidden' });
    installCurrentCopy();
    const oldWorker = worker;
    const newWorker = context.waitForEvent('serviceworker', {
      predicate: next => next !== oldWorker && next.url() === oldWorker.url(), timeout: 15000
    }).catch(error => ({ startupError: error.message }));
    await oldWorker.evaluate(() => chrome.runtime.reload()).catch(error => {
      if (!/closed|destroyed|Target page/i.test(error.message)) throw error;
    });
    // Opening an extension page is a normal way to wake its service worker.
    // Resource access can briefly be blocked while the reload is in progress.
    const wake = await context.newPage();
    const deadline = Date.now() + 10000;
    let wakeError;
    let awake = false;
    while (Date.now() < deadline) {
      try {
        await wake.goto(`chrome-extension://${id}/popup.html`, { timeout: 1000 });
        awake = await wake.evaluate(version => chrome.runtime.getManifest().version === version, currentVersion);
        if (awake) break;
      } catch (error) {
        if (!/ERR_BLOCKED_BY_CLIENT|ERR_ABORTED|Timeout/i.test(error.message)) throw error;
        wakeError = error;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(awake, `Reloaded extension page did not become available: ${wakeError?.message || 'wrong version'}`);
    worker = await newWorker;
    if (worker.startupError) throw new Error(worker.startupError);
    await waitForSettings(wake);
    assert.equal(await wake.locator('#textInput').inputValue(), legacySettings.text);
    assert.equal(await wake.locator('#speedSlider').inputValue(), legacySettings.speed);
    assert.equal(await wake.locator('#typoChanceSlider').inputValue(), legacySettings.typoChance);
    const hasTypoHelper = await worker.evaluate(() => typeof PTTypoRate !== 'undefined');
    if (hasTypoHelper) assert.equal(await wake.locator('#typoChanceValue').textContent(), '5%');
    await wake.close();
    const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
    assert.equal(manifest.version, currentVersion);
    assert.equal(manifest.permissions.includes('webNavigation'), false);
    assert.equal(new URL(worker.url()).host, id);
    assert.equal((await worker.evaluate(() => chrome.storage.local.get('upgradeFixture'))).upgradeFixture, 'preserved');
    const preservedSettings = (await worker.evaluate(() => chrome.storage.local.get('pasteTyperSettings'))).pasteTyperSettings;
    for (const key of ['text', 'speed', 'typoChance']) assert.equal(preservedSettings[key], legacySettings[key]);
    console.log('PASS saved Unicode source, legacy privacy default, speed and 5% typo setting survive upgrade');
    const openPanel = () => route({ action: 'toggleFloatingUI' }, panelTabId);
    const recovery = await openPanel();
    assert.equal(await oldPanel.count(), 1, 'opening a panel after an update must not overlay a stale panel');
    assert.equal(recovery.success, false);
    assert.match(recovery.error, /draft.*refresh/i);
    assert.equal(await oldPanel.locator('#textInput').inputValue(), 'Local panel draft');
    assert.equal(await panelPage.locator('#input').inputValue(), 'Unsaved page work');
    await oldPanel.locator('#textInput').focus();
    const unselected = await route({ action: 'startTyping', text: 'X', speed: 10, typoChance: 0 }, panelTabId);
    assert.equal(unselected.success, false, 'a stale panel must not send the draft into a fallback field');
    assert.match(unselected.error, /select|choose/i);
    const unselectedClear = await route({ action: 'resetTyping' }, panelTabId);
    assert.equal(unselectedClear.success, false);
    await panelPage.evaluate(() => {
      const button = document.createElement('button');
      button.textContent = 'Page action';
      document.body.appendChild(button);
      button.focus();
    });
    assert.equal((await route({ action: 'startTyping', text: 'X', speed: 10, typoChance: 0 }, panelTabId)).success,
      false, 'focusing a page button does not select a field for recovery');
    assert.equal((await route({ action: 'resetTyping' }, panelTabId)).success, false);
    assert.equal(await panelPage.locator('#input').inputValue(), 'Unsaved page work');
    assert.equal(await panelPage.locator('#other').inputValue(), 'UNTOUCHED');
    const popup = await context.newPage();
    await popup.addInitScript(id => { chrome.tabs.query = async () => [{ id }]; }, panelTabId);
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await waitForSettings(popup);
    await popup.locator('#openFloatingUI').click();
    await popup.locator('#status').filter({ hasText: recovery.error }).waitFor();
    assert.equal(await popup.locator('#textInput').inputValue(), legacySettings.text);
    const draft = await oldPanel.locator('#textInput').inputValue();
    await popup.locator('#textInput').fill(draft);
    await popup.locator('#findInputs').click();
    await popup.locator('#navigationStatus').filter({ hasText: 'Input 1 / 2' }).waitFor();
    await popup.locator('#nextInput').click();
    await popup.locator('#navigationStatus').filter({ hasText: 'Input 2 / 2' }).waitFor();
    await popup.locator('#selectInput').click();
    const expected = await panelPage.locator('#other').evaluate((field, text) =>
      field.value.slice(0, field.selectionStart) + text + field.value.slice(field.selectionEnd), draft);
    await popup.locator('#startTyping').click();
    await panelPage.waitForFunction(value => document.getElementById('other').value === value, expected);
    await done(panelTabId);
    assert.equal(await panelPage.locator('#input').inputValue(), 'Unsaved page work');
    assert.equal(await oldPanel.locator('#textInput').inputValue(), draft);
    await popup.close();
    await panelPage.reload();
    // A page-owned ID collision must neither block the real panel nor be removed.
    await panelPage.evaluate(() => {
      const host = document.createElement('div');
      host.id = 'paste-typer-floating-ui';
      const root = host.attachShadow({ mode: 'open' });
      const header = document.createElement('div');
      header.className = 'floating-header';
      header.textContent = 'Page widget';
      const body = document.createElement('div');
      body.className = 'floating-container';
      body.append(document.createElement('button'));
      root.append(header, body);
      document.body.appendChild(host);
    });
    assert.equal((await openPanel()).success, true);
    await oldPanel.locator('#startTyping').waitFor();
    assert.equal(await oldPanel.locator('#startTyping').count(), 1);
    assert.equal(await oldPanel.first().evaluate(host => host.shadowRoot.textContent), 'Page widget');
    await panelPage.close();
    assert.equal((await route({ action: 'toggleFloatingUI' }, closedPanelId)).success, true);
    await visiblePanel.locator('#startTyping').waitFor();
    assert.equal(await visiblePanel.count(), 1);
    await closedPanelPage.close();
    await worker.evaluate(settings => chrome.storage.local.set({ pasteTyperSettings: settings }), legacySettings);
    console.log('PASS open-panel upgrade preserves drafts, permits toolbar typing, and reopens after refresh');
    let oldTab;
    try { oldTab = await route({ action: 'startInputNavigation' }); }
    catch (error) { oldTab = { error: error.message }; }
    console.log('OBSERVED already-open tab after unpacked reload:', JSON.stringify(oldTab));
    assert.equal(await page.locator('#input').inputValue(), 'OLD', 'reload never rewrites the field');
    if (oldTab.error) assert.match(oldTab.error, /refresh|reload|receiving end|connection/i);
    else assert.ok(oldTab.count > 0, 'An already-open fixture must find its two editable fields.');
    const pageKinds = oldTab.count > 0 ? ['already-open', 'refreshed', 'new'] : ['refreshed', 'new'];
    for (const kind of pageKinds) {
      const target = kind === 'new' ? await context.newPage() : page;
      await target.bringToFront();
      const targetUrl = kind === 'new' ? url + '?new=1' : url;
      if (kind === 'refreshed') await target.reload();
      else if (kind === 'new') await target.goto(targetUrl);
      const targetId = await findTab(targetUrl);
      assert.ok((await route({ action: 'startInputNavigation' }, targetId)).count > 0);
      await route({ action: 'stopInputNavigation' }, targetId);
      await target.locator('#input').focus();
      await target.locator('#input').evaluate(element => element.setSelectionRange(element.value.length, element.value.length));
      await route({ action: 'startTyping', text: 'NEW', speed: 10, typoChance: 0 }, targetId);
      await done(targetId);
      assert.equal(await target.locator('#input').inputValue(), kind === 'already-open' ? 'OLDNEW' : 'NEW');
      await route({ action: 'startTyping', text: 'long enough to stop', speed: 200, typoChance: 0 }, targetId);
      await route({ action: 'stopTyping' }, targetId);
      const stopped = await target.locator('#input').inputValue();
      await new Promise(resolve => setTimeout(resolve, 500));
      assert.equal(await target.locator('#input').inputValue(), stopped);
      await route({ action: 'toggleFloatingUI' }, targetId);
      await target.locator('#paste-typer-floating-ui').locator('#startTyping').waitFor();
      const panel = target.locator('#paste-typer-floating-ui');
      await waitForSettings(panel);
      assert.equal(await panel.locator('#textInput').inputValue(), legacySettings.text);
      assert.equal(await panel.locator('#speedSlider').inputValue(), legacySettings.speed);
      if (hasTypoHelper) assert.equal(await panel.locator('#typoChanceValue').textContent(), '5%');
      assert.equal(await target.locator('#other').inputValue(), 'UNTOUCHED');
      await panel.locator('#textInput').fill('PANEL');
      await panel.locator('#typoChanceSlider').press('Home');
      await target.locator('#input').focus();
      await panel.locator('#startTyping').click();
      // A trusted click starts asynchronous routing; old stopped progress is
      // not completion of this new Start. Wait for its actual field delivery.
      await target.waitForFunction(expected => document.getElementById('input').value === expected, stopped + 'PANEL');
      await done(targetId);
      assert.equal(await target.locator('#input').inputValue(), stopped + 'PANEL');
      await panel.locator('#closeBtn').click();
      // The floating panel saves edits asynchronously. Restore the fixture
      // through the same queue before checking the next upgraded page.
      await worker.evaluate(settings => settingsQueue.then(() =>
        chrome.storage.local.set({ pasteTyperSettings: settings })), legacySettings);
      console.log(`PASS ${kind} page: Navigate, exact Start, Stop, Floating Start and saved settings`);
    }
    const rowPage = await context.newPage();
    await rowPage.goto(url + '?upgraded-row');
    const rows = await context.newPage();
    await rows.goto(`chrome-extension://${id}/rows/panel.html#${await findTab(rowPage.url())}`);
    await rows.locator('#file:enabled').setInputFiles({ name: 'upgrade.csv', mimeType: 'text/csv',
      buffer: Buffer.from('Name\nRenée') });
    await rows.locator('#mapping select').selectOption({ label: 'input' });
    await rows.locator('#saveMap').click();
    await rows.locator('#fillRow').click();
    await rows.locator('#status').filter({ hasText: 'Filled row 1 of 1' }).waitFor();
    assert.equal(await rowPage.locator('#input').inputValue(), 'Renée');
    assert.equal(await rowPage.locator('#other').inputValue(), 'UNTOUCHED');
    const stored = await worker.evaluate(() => chrome.storage.local.get('pasteTyperSettings'));
    assert.equal(stored.pasteTyperSettings.text, legacySettings.text);
    console.log('PASS upgraded installation fills a mapped row and preserves the saved draft');
    await rowPage.bringToFront();
    await rowPage.evaluate(() => {
      const field = document.createElement('textarea');
      field.id = 'qa'; document.body.append(field); field.focus();
    });
    const checked = await route({ action: 'checkEditor' }, await findTab(rowPage.url()));
    assert.equal(checked.success, true, checked.error);
    assert.equal(checked.result.actual, 'Café🙂\nLine B');
    assert.equal(await rowPage.locator('#other').inputValue(), 'UNTOUCHED');
    assert.equal(await rowPage.locator('#input').inputValue(), 'Renée');
    console.log('PASS upgraded installation checks an empty editor without changing other fields');
    console.log('ENVIRONMENT', JSON.stringify({ chrome: context.browser().version(), os: os.platform(), release: os.release(), from: oldRef, oldVersion, to: manifest.version }));
    console.log('NOT TESTED: real Web Store update; permission-disabled installation recovery.');
  } finally {
    await context?.close();
    server.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
