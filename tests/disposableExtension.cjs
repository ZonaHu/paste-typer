const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require(path.join(process.env.PT_TEST_DEPS, 'node_modules/playwright'));

async function disposableExtension(t, configure = () => {}) {
  const source = process.env.PT_EXTENSION_DIR || path.join(__dirname, '..');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-test-'));
  const extension = path.join(scratch, 'extension');
  let context;
  t.after(async () => {
    try { await context?.close(); }
    finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  });
  fs.mkdirSync(extension);
  for (const file of fs.readdirSync(source)) {
    if (/^(content|rows)$|\.(js|html|json|png)$/.test(file)) {
      fs.cpSync(path.join(source, file), path.join(extension, file), { recursive: true });
    }
  }
  configure(extension);
  context = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
    headless: true, channel: 'chrome', ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging']
  });
  context.setDefaultTimeout(5000);
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });
  const matches = w => w.url() === 'chrome-extension://' + id + '/background.js';
  const worker = context.serviceWorkers().find(matches) ||
    await context.waitForEvent('serviceworker', matches);
  // Confirm that onInstalled ran and the real context menu was registered.
  const ready = await worker.evaluate(async () => {
    for (let i = 0; i < 50; i++) {
      const ok = await new Promise(resolve =>
        chrome.contextMenus.update('pasteTyper', { enabled: true }, () => resolve(!chrome.runtime.lastError)));
      if (ok) return true;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return false;
  });
  assert.ok(ready, 'Missing Paste as typed text menu item');
  return { context, cdp, id, worker };
}

module.exports = { disposableExtension };
