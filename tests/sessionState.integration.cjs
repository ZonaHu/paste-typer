// Run with PT_TEST_DEPS pointing at a directory containing playwright.
// Uses a disposable extension copy and Chrome profile, never personal state.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium } = require(path.join(process.env.PT_TEST_DEPS, 'node_modules/playwright'));
const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-typer-standard-'));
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
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<input id="input"><textarea id="textarea"></textarea><div id="rich" contenteditable="true"></div><textarea id="other">UNTOUCHED</textarea>');
});
(async () => {
  let context;
  try {
    await new Promise(resolve => server.listen(0, resolve));
    context = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
      headless: true, channel: 'chrome', ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging']
    });
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const tabId = await worker.evaluate(async () => (await chrome.tabs.query({})).find(t => t.url?.startsWith('http://127.0.0.1:')).id);
    context.setDefaultTimeout(7000);
    const route = message => worker.evaluate(({ tabId, message }) => frameRouter.route(tabId, message, 0), { tabId, message });
    await route({ action: 'getTypingProgress' });
    await worker.evaluate(tabId => chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, world: 'ISOLATED', func: () => {
      pasteTyper.pauseChance = 0;
      pasteTyper.typoCorrectionDelay = 1200;
      Math.random = () => 0;
    } }), tabId);
    await page.locator('#textarea').focus();
    await route({ action: 'toggleFloatingUI' });
    const panel = page.locator('#paste-typer-floating-ui');
    await panel.locator('#pauseTyping').waitFor();
    let popup;
    const openPopup = async () => {
      popup = await context.newPage();
      await popup.addInitScript(tabId => { chrome.tabs.query = async () => [{ id: tabId }]; }, tabId);
      await popup.goto(`chrome-extension://${id}/popup.html`);
    };
    await openPopup();
    await popup.locator('#textInput').fill('abcdefghij');
    await popup.locator('#typoChanceSlider').fill('50');
    await popup.locator('#startTyping').click();
    await page.waitForFunction(() => document.getElementById('textarea').value.length > 0);
    await panel.locator('#pauseTyping').click();
    await popup.locator('#pauseTyping').filter({ hasText: 'Resume' }).waitFor();
    await panel.locator('#pauseTyping').filter({ hasText: 'Resume' }).waitFor();
    assert.equal((await route({ action: 'getTypingProgress' })).state, 'paused');
    assert.equal(await popup.locator('#startTyping').isDisabled(), true);
    assert.equal(await panel.locator('#startTyping').isDisabled(), true);
    const pausedText = await page.locator('#textarea').inputValue();
    await new Promise(resolve => setTimeout(resolve, 1400));
    assert.equal(await page.locator('#textarea').inputValue(), pausedText, 'paused correction cannot backspace or type');
    await popup.close(); await openPopup();
    await popup.locator('#pauseTyping').filter({ hasText: 'Resume' }).waitFor();
    await popup.locator('#pauseTyping').click();
    await panel.locator('#pauseTyping').filter({ hasText: 'Pause' }).waitFor();
    await worker.evaluate(({tabId}) => backgroundService.handleCommand('stop-typing', {id:tabId}), {tabId});
    await popup.locator('#status').filter({ hasText: 'Typing stopped' }).waitFor();
    await panel.locator('#status').filter({ hasText: 'Stopped' }).waitFor();
    const stopped = await page.locator('#textarea').inputValue();
    await new Promise(resolve => setTimeout(resolve, 1400));
    assert.equal(await page.locator('#textarea').inputValue(), stopped);
    assert.equal((await route({ action: 'getTypingProgress' })).state, 'stopped');
    await panel.locator('#textInput').fill('XYZ');
    await panel.locator('#typoChanceSlider').press('Home');
    await panel.locator('#startTyping').click();
    await popup.locator('#status').filter({ hasText: 'Typing complete' }).waitFor();
    await panel.locator('#status').filter({ hasText: 'Typing complete' }).waitFor();
    assert.equal((await route({ action: 'getTypingProgress' })).state, 'completed');
    assert.equal(await page.locator('#textarea').inputValue(), stopped + 'XYZ');
    // A second short run can complete entirely between UI polls.
    await panel.locator('#textInput').fill('!');
    await panel.locator('#startTyping').click();
    await panel.locator('#status').filter({ hasText: 'Typing complete' }).waitFor();
    await popup.locator('#status').filter({ hasText: 'Typing complete' }).waitFor();
    assert.equal(await page.locator('#textarea').inputValue(), stopped + 'XYZ!');
    // Unlike a popup, the floating panel can own focus inside the editor
    // document. Resume must restore the remembered target and caret first.
    await panel.locator('#textInput').fill('resume through floating controls');
    await panel.locator('#speedSlider').fill('100');
    await panel.locator('#startTyping').click();
    await page.waitForFunction(before => document.getElementById('textarea').value !== before, stopped + 'XYZ!');
    await panel.locator('#pauseTyping').click();
    await panel.locator('#pauseTyping').filter({ hasText: 'Resume' }).waitFor();
    const beforeResume = await page.locator('#textarea').inputValue();
    await panel.locator('#textInput').focus();
    await panel.locator('#pauseTyping').click();
    await page.waitForFunction(before => document.getElementById('textarea').value !== before, beforeResume);
    assert.equal((await route({ action: 'getTypingProgress' })).error, null);
    await panel.locator('#stopTyping').click();
    await panel.locator('#status').filter({ hasText: 'Stopped' }).waitFor();
    assert.equal(await panel.locator('#startTyping').isEnabled(), true);
    assert.equal(await panel.locator('#pauseTyping').isDisabled(), true);
    assert.equal(await panel.locator('#stopTyping').isDisabled(), true);
    await popup.locator('#textInput').fill('popup restart after floating Stop');
    await popup.locator('#speedSlider').fill('100');
    await popup.locator('#startTyping').click();
    await panel.locator('#stopTyping').waitFor({ state: 'visible' });
    await page.waitForFunction(() => !document.getElementById('paste-typer-floating-ui')
      .shadowRoot.getElementById('stopTyping').disabled);
    await popup.locator('#stopTyping').click();
    await panel.locator('#status').filter({ hasText: 'Stopped' }).waitFor();
    console.log('PASS floating Resume restores editor focus; Stop restores enabled Start without reopening');
    // A press moves focus on mousedown, but its command is sent on mouseup. Hold
    // each control while characters are due: the field must keep focus, or the
    // engine reports that the page rejected the text. Start is disabled by then;
    // a disabled button gets no mouse events but still takes focus from the field.
    const typeTwoMore = async from => {
      let progress;
      do {
        await new Promise(resolve => setTimeout(resolve, 20));
        progress = await route({ action: 'getTypingProgress' });
      } while (progress.state === 'running' && progress.position < from.position + 2);
      return progress;
    };
    for (const control of ['pauseTyping', 'startTyping', 'stopTyping', 'closeBtn']) {
      await panel.locator('#textInput').fill('A control held during typing must not fail it. '.repeat(3));
      await panel.locator('#startTyping').click();
      await panel.locator('#startTyping:disabled').waitFor();
      const box = await panel.locator('#' + control).boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      const held = await typeTwoMore(await route({ action: 'getTypingProgress' }));
      await page.mouse.up();
      assert.equal(held.error, null, `holding ${control} must not fail typing`);
      assert.equal(held.state, 'running', `typing continues until ${control} is released`);
      if (control === 'pauseTyping') {
        await panel.locator('#pauseTyping').filter({ hasText: 'Resume' }).waitFor();
        assert.equal((await route({ action: 'getTypingProgress' })).state, 'paused');
      } else if (control === 'stopTyping') {
        await panel.locator('#status').filter({ hasText: 'Stopped' }).waitFor();
      } else {
        if (control === 'closeBtn') await panel.waitFor({ state: 'hidden' });
        assert.equal((await typeTwoMore(held)).state, 'running', `typing continues after ${control}`);
      }
      await route({ action: 'stopTyping' });
      if (control === 'closeBtn') await route({ action: 'toggleFloatingUI' });
      await panel.locator('#startTyping:enabled').waitFor();
    }
    console.log('PASS held Pause, Stop, Close and disabled Start leave focus in the field, so typing continues until the control acts');
    // Stop and Clear must keep the open popup observing sessions from the panel.
    for (const action of ['stopTyping', 'resetTyping']) {
      await route({ action: 'startTyping', text: 'long enough to stop', typoChance: 0 });
      await popup.locator('#stopTyping').waitFor({ state: 'visible' });
      await popup.locator('#' + action).click();
      try {
        if (action === 'stopTyping') {
          await popup.locator('#status').filter({ hasText: 'Typing stopped' }).waitFor();
        } else {
          // Clear ends in the shared stopped state. A progress poll can replace
          // its brief acknowledgement; verify the actual deletion and controls.
          await page.waitForFunction(() => document.getElementById('textarea').value === '');
          assert.equal((await route({ action: 'getTypingProgress' })).state, 'stopped');
          assert.equal(await popup.locator('#startTyping').isEnabled(), true);
        }
      } catch (error) {
        console.error('CONTROL FAILURE', action, await route({ action: 'getTypingProgress' }),
          { popup: await popup.locator('#status').textContent(), panel: await panel.locator('#status').textContent(),
            field: await page.locator('#textarea').inputValue() });
        throw error;
      }
      await panel.locator('#textInput').fill('R');
      await panel.locator('#startTyping').click();
      await popup.locator('#status').filter({ hasText: 'Typing complete' }).waitFor();
      assert.equal((await route({ action: 'getTypingProgress' })).state, 'completed');
    }
    // Hold Clear at target discovery while both UIs observe the same operation.
    await worker.evaluate(tabId => chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, world: 'ISOLATED', func: () => {
      const original = adapterManager.getAdapter.bind(adapterManager);
      let release;
      const held = new Promise(resolve => { release = resolve; });
      adapterManager.getAdapter = (...args) => {
        const adapter = original(...args), getTarget = adapter.getTarget.bind(adapter);
        adapter.getTarget = async (...args) => { const target = await getTarget(...args); await held; return target; };
        return adapter;
      };
      globalThis.releaseClearTarget = () => { adapterManager.getAdapter = original; release(); };
    } }), tabId);
    const beforeClear = await page.locator('#textarea').inputValue();
    const clearing = route({ action: 'resetTyping' }).catch(error => ({ success: false, error: error.message }));
    await popup.locator('#status').filter({ hasText: 'Clearing' }).waitFor();
    await panel.locator('#status').filter({ hasText: 'Clearing' }).waitFor();
    assert.equal(await popup.locator('#startTyping').isDisabled(), true);
    assert.equal(await panel.locator('#startTyping').isDisabled(), true);
    assert.equal(await popup.locator('#pauseTyping').isDisabled(), true);
    assert.equal(await panel.locator('#pauseTyping').isDisabled(), true);
    await assert.rejects(route({ action: 'startTyping', text: 'OVERLAP' }), /already running|clear/i);
    await panel.locator('#stopTyping').click();
    await worker.evaluate(tabId => chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, world: 'ISOLATED',
      func: () => releaseClearTarget() }), tabId);
    assert.equal((await clearing).success, false);
    assert.equal(await page.locator('#textarea').inputValue(), beforeClear);
    assert.equal((await route({ action: 'getTypingProgress' })).state, 'stopped');
    console.log('PASS Clear blocks overlapping Start in both UIs; trusted Stop cancels delayed Clear without deleting text');
    console.log('PASS cross-UI Pause/Resume, popup reopen, shortcut Stop during correction, quick completion, and external restart after popup Stop/Clear');
  } finally {
    await context?.close(); server.close(); fs.rmSync(scratch, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
