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
  if (req.url === '/search-like') {
    res.end('<input type="file" hidden><input type="text" hidden><textarea id="search" name="q"></textarea>');
    return;
  }
  if (req.url === '/notion-like') {
    res.end('<main class="notion-page-content"><h1 data-block-id="title" contenteditable="true">Keep this title</h1><div data-block-id="body" contenteditable="true">Body text</div></main>');
    return;
  }
  if (req.url === '/notion-root') {
    res.end(`<div contenteditable="true" data-content-editable-root="true" role="group">
      <div id="page-controls" contenteditable="false">Add icon Add cover</div>
      <h1 id="title" contenteditable="true" data-content-editable-leaf="true">Keep this title</h1>
      <div id="body" contenteditable="true" data-content-editable-leaf="true" role="textbox" style="white-space:break-spaces">LEFT|RIGHT</div>
      <div id="unrelated" contenteditable="true" data-content-editable-leaf="true">Keep this block</div>
    </div><script>
      document.querySelector('[data-content-editable-root]').addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          if (event.shiftKey) {
            // The current Notion handler queues a literal line break without
            // canceling an untrusted key. Native execCommand would split the
            // editing host here, unlike Notion's own document model.
            setTimeout(() => {
              const selection = getSelection(), range = selection.getRangeAt(0);
              const point = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
              const leaf = point.closest('[data-content-editable-leaf]');
              const after = range.cloneRange(); after.collapse(false); after.setEnd(leaf, leaf.childNodes.length);
              const text = document.createTextNode(after.toString() === '' ? '\\n\\u200b' : '\\n');
              range.deleteContents(); range.insertNode(text); range.setStart(text, 1); range.collapse(true);
              selection.removeAllRanges(); selection.addRange(range); leaf.normalize();
              leaf.dispatchEvent(new InputEvent('input', { data: '\\n', inputType: 'insertLineBreak', bubbles: true }));
            }, 10);
          }
          else { event.preventDefault(); throw new Error('Plain Enter would leave the selected leaf'); }
        }
      });
      document.querySelector('[data-content-editable-root]').addEventListener('beforeinput', event => {
        const leaf = getSelection().anchorNode?.parentElement.closest('[data-content-editable-leaf]');
        if (!leaf?.textContent.endsWith('\\n\\u200b')) return;
        event.preventDefault();
        const walker = document.createTreeWalker(leaf, NodeFilter.SHOW_TEXT);
        let last; while (walker.nextNode()) last = walker.currentNode;
        const range = document.createRange(); range.setStart(last, last.length - 1);
        range.setEnd(last, last.length);
        getSelection().removeAllRanges(); getSelection().addRange(range);
        document.execCommand('insertText', false, event.data);
      });
      document.querySelector('[data-content-editable-root]').addEventListener('input', () => {
        document.getElementById('page-controls').remove();
      }, { once: true });
    </script>`);
    return;
  }
  res.end('<input id="input"><input id="email" type="email"><input id="url" type="url"><input id="tel" type="tel"><textarea id="textarea"></textarea><div id="rich" contenteditable="true"></div><textarea id="other">UNTOUCHED</textarea><input type="text" disabled><input type="text" readonly><div contenteditable="false">LOCKED</div>');
});
(async () => {
  let context;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
      headless: true, channel: 'chrome', ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging']
    });
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });
    const extensionWorker = worker => worker.url() === `chrome-extension://${id}/background.js`;
    const worker = context.serviceWorkers().find(extensionWorker) ||
      await context.waitForEvent('serviceworker', { predicate: extensionWorker });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const tabId = await worker.evaluate(async () => (await chrome.tabs.query({})).find(t => t.url?.startsWith('http://127.0.0.1:')).id);
    await page.evaluate(port => {
      const iframe = document.createElement('iframe');
      iframe.src = `http://localhost:${port}/`;
      document.body.appendChild(iframe);
    }, server.address().port);
    const discovery = await worker.evaluate(tabId => frameRouter.prepare(tabId), tabId);
    assert.ok(discovery.missingOrigins.includes(`http://localhost:${server.address().port}/*`));
    assert.ok(discovery.available.some(frame => frame.frameId === 0));
    console.log('PASS ungranted embedded site is discoverable without webNavigation permission');
    await worker.evaluate(tabId => frameRouter.prepare(tabId), tabId);
    const route = message => worker.evaluate(({ tabId, message }) => frameRouter.route(tabId, message, 0), { tabId, message });
    const waitDone = async () => {
      for (let i = 0; i < 200; i++) {
        const state = await route({ action: 'getTypingProgress' });
        if (!state.isTyping) { assert.equal(state.error, null); return; }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Typing timed out');
    };
    const prepare = async (field, end = 6) => {
      await page.bringToFront();
      await page.evaluate(({ field, end }) => {
        const el = document.getElementById(field);
        if (el.isContentEditable) {
          el.innerHTML = '<b>abc</b><span>DEF</span><i>ghi</i>';
          el.focus();
          const range = document.createRange();
          range.setStart(el.children[1].firstChild, 0);
          range.setEnd(el.children[1].firstChild, end === 6 ? 3 : 0);
          const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
        } else {
          el.value = 'abcDEFghi'; el.focus(); el.setSelectionRange(3, end);
        }
        // Mimic a framework tracker: input notifications must update model state.
        el.dataset.model = el.value ?? el.textContent;
        el.oninput = () => { el.dataset.model = el.value ?? el.textContent; };
        document.dispatchEvent(new Event('selectionchange'));
      }, { field, end });
    };
    const verify = async (field, expected) => {
      assert.equal(await page.locator(`#${field}`).evaluate(el => el.value ?? el.textContent), expected);
      assert.equal(await page.locator(`#${field}`).getAttribute('data-model'), expected);
      assert.equal(await page.locator('#other').inputValue(), 'UNTOUCHED');
    };
    for (const field of ['input', 'textarea', 'rich']) {
      for (const end of [3, 6]) {
        await prepare(field, end);
        await route({ action: 'startTyping', text: 'XYZ', speed: 10, typoChance: 0, targetElement: true });
        await waitDone();
        await verify(field, end === 3 ? 'abcXYZDEFghi' : 'abcXYZghi');
      }
      if (field === 'rich') {
        assert.equal(await page.locator('#rich b').textContent(), 'abc');
        assert.equal(await page.locator('#rich i').textContent(), 'ghi');
      }
      console.log(`PASS ${field}: insertion, selection replacement, model events, unrelated content`);
    }
    for (const field of ['email', 'url', 'tel']) {
      await page.locator(`#${field}`).evaluate(el => {
        el.value = 'abc'; el.focus();
        el.dataset.model = el.value;
        el.oninput = () => { el.dataset.model = el.value; };
      });
      await route({ action: 'startTyping', text: 'XYZ', speed: 10, typoChance: 0, targetElement: true });
      await waitDone();
      await verify(field, 'abcXYZ');
    }
    console.log('PASS email/url/tel fields without selection APIs append and notify input');
    await page.locator('#email').evaluate(el => {
      el.value = 'abc'; el.focus();
      el.dataset.model = el.value;
    });
    await route({ action: 'startTyping', text: 'abcdefghij', speed: 10, typoChance: 1, targetElement: true });
    await waitDone();
    await verify('email', 'abcabcdefghij');
    console.log('PASS typo correction backspaces in email input without selection API');
    await route({ action: 'resetTyping' });
    assert.equal(await page.locator('#email').inputValue(), '');
    assert.equal(await page.locator('#email').getAttribute('data-model'), '');
    console.log('PASS Clear works in email input without selection API');
    await page.locator('#email').evaluate(el => {
      el.value = 'protected'; el.focus();
      el.oninput = () => { el.value = 'protected'; };
    });
    const refusedClear = await route({ action: 'resetTyping' });
    assert.equal(refusedClear.success, false);
    assert.match(refusedClear.error, /did not clear|changed or rejected backspace/);
    assert.equal(await page.locator('#email').inputValue(), 'protected');
    console.log('PASS Clear reports failure when page restores field content');
    const navigation = await route({ action: 'startInputNavigation' });
    assert.equal(navigation.count, 7);
    await route({ action: 'stopInputNavigation' });
    assert.equal((await route({ action: 'findAndHighlightInputs' })).count, 7);
    console.log('PASS navigation skips disabled, read-only and non-editable controls');
    await prepare('input');
    await page.locator('#input').evaluate(el => {
      el.addEventListener('keydown', event => {
        const start = el.selectionStart; const end = el.selectionEnd;
        el.value = el.value.slice(0, start) + event.key + el.value.slice(end);
        el.setSelectionRange(start + event.key.length, start + event.key.length);
      }, { once: true });
    });
    await route({ action: 'startTyping', text: 'X', speed: 10, typoChance: 0, targetElement: true });
    await waitDone();
    await verify('input', 'abcXghi');
    console.log('PASS page-handled keydown does not duplicate inserted character');
    await prepare('textarea');
    await route({ action: 'toggleFloatingUI' });
    const panel = page.locator('#paste-typer-floating-ui');
    await panel.locator('#textInput').fill('XYZ');
    await panel.locator('#typoChanceSlider').fill('0');
    await panel.locator('#startTyping').click();
    await page.waitForFunction(() => document.getElementById('textarea').value === 'abcXYZghi');
    await panel.locator('#status').filter({ hasText: 'Typing complete' }).waitFor();
    await waitDone(); await verify('textarea', 'abcXYZghi');
    console.log('PASS floating UI retains selected range');
    await page.evaluate(() => {
      window.panelEventLeaks = [];
      window.panelInputTrap = event => {
        if (event.target.id !== 'paste-typer-floating-ui') return;
        window.panelEventLeaks.push(event.type);
        if (event.type === 'beforeinput') {
          document.getElementById('textarea').value = 'LEAKED PANEL INPUT';
          event.preventDefault();
        }
      };
      for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'paste']) {
        document.addEventListener(type, window.panelInputTrap);
      }
    });
    await panel.locator('#textInput').press('ControlOrMeta+A');
    await panel.locator('#textInput').pressSequentially('PANEL SOURCE');
    assert.equal(await panel.locator('#textInput').inputValue(), 'PANEL SOURCE');
    await verify('textarea', 'abcXYZghi');
    assert.deepEqual(await page.evaluate(() => window.panelEventLeaks), []);
    await page.evaluate(() => {
      for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'paste']) {
        document.removeEventListener(type, window.panelInputTrap);
      }
    });
    console.log('PASS source-field keyboard/input events stay inside the floating panel, away from page editor shortcuts');
    await prepare('input');
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await popup.evaluate(tabId => { chrome.tabs.query = async () => [{ id: tabId }]; }, tabId);
    await popup.locator('#textInput').fill('XYZ');
    await popup.locator('#typoChanceSlider').fill('0');
    await popup.locator('#startTyping').click();
    await page.waitForFunction(() => document.getElementById('input').value === 'abcXYZghi');
    await popup.locator('#status').filter({ hasText: 'Typing complete' }).waitFor();
    await waitDone(); await verify('input', 'abcXYZghi');
    await popup.evaluate(() => {
      window.mockSession = 999;
      chrome.runtime.sendMessage = async request => {
        if (request.message?.action === 'startTyping') { window.mockSession++; return { success: true }; }
        if (request.message?.action === 'getTypingProgress') return {
          sessionId: window.mockSession, state: 'completed', position: 1, total: 1, isTyping: false, isPaused: false,
          error: null, deliveryVerified: false
        };
        return { success: true };
      };
    });
    await popup.locator('#startTyping').click();
    await popup.locator('#status').filter({ hasText: 'Keystrokes sent. Check the document for missing text.' }).waitFor();
    assert.match(await popup.locator('#status').getAttribute('class'), /info/);
    console.log('PASS popup does not claim verified canvas completion');
    await popup.evaluate(() => {
      chrome.runtime.sendMessage = async request => {
        if (request.message?.action === 'startTyping') return { success: true };
        throw new Error('Could not establish connection. Receiving end does not exist.');
      };
    });
    await popup.locator('#startTyping').click();
    await popup.locator('#status').filter({ hasText: 'Paste Typer lost its connection.' }).waitFor();
    assert.equal(await popup.locator('#startTyping').isVisible(), true);
    assert.equal(await popup.locator('#stopTyping').isVisible(), false);
    console.log('PASS popup progress connection loss is visible and restores Start');
    await popup.evaluate(() => {
      chrome.runtime.sendMessage = async () => {
        throw new Error('Could not establish connection. Receiving end does not exist.');
      };
      document.getElementById('findInputs').disabled = false;
    });
    await popup.locator('#findInputs').click();
    await popup.locator('#status').filter({ hasText: 'Paste Typer lost its connection. Refresh this page' }).waitFor();
    await popup.close();
    console.log('PASS popup retains selected range and explains lost connection');
    // Context-menu handler dispatches this same frame-scoped start request.
    await prepare('textarea');
    await route({ action: 'startTyping', text: 'XYZ', targetElement: true, typoChance: 0 });
    await waitDone(); await verify('textarea', 'abcXYZghi');
    console.log('PASS context-menu routing contract (native menu/clipboard not automated)');
    await prepare('textarea');
    await route({ action: 'resetTyping' });
    assert.equal(await page.locator('#textarea').inputValue(), '');
    assert.equal(await page.locator('#other').inputValue(), 'UNTOUCHED');
    console.log('PASS explicit Clear still clears selected field');
    await page.goto(`http://127.0.0.1:${server.address().port}/notion-like`);
    await page.evaluate(() => {
      const body = document.querySelector('[data-block-id="body"]');
      body.focus();
      document.addEventListener('keydown', event => {
        if (event.target !== body) return;
        if (event.key.toLowerCase() === 'a' && event.ctrlKey) {
          setTimeout(() => {
            const range = document.createRange();
            range.selectNodeContents(document.querySelector('main'));
            const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
          }, 0);
        }
        if (event.key === 'Delete') {
          const selection = getSelection();
          if (selection.rangeCount) selection.getRangeAt(0).deleteContents();
        }
      });
      document.dispatchEvent(new Event('selectionchange'));
    });
    const notionClear = await route({ action: 'resetTyping' });
    const notionContent = await page.evaluate(() => ({
      title: document.querySelector('[data-block-id="title"]')?.textContent,
      body: document.querySelector('[data-block-id="body"]')?.textContent
    }));
    assert.deepEqual(notionContent, { title: 'Keep this title', body: 'Body text' });
    assert.match(notionClear.error, /Clear is unavailable/);
    console.log('PASS Notion-style page blocks unsafe Clear without deleting title or body');
    await page.goto(`http://127.0.0.1:${server.address().port}/notion-root`);
    await route({ action: 'getTypingProgress' });
    await page.locator('#body').click();
    await page.evaluate(() => {
      const body = document.getElementById('body');
      const range = document.createRange(); range.setStart(body.firstChild, 4); range.setEnd(body.firstChild, 5);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    assert.equal(await page.evaluate(() => document.activeElement.hasAttribute('data-content-editable-root')), true,
      'Notion keeps native focus on the page root while the caret is in a leaf');
    const notionSource = 'Inserted 中文 e\u0301 😀 👨‍👩‍👧‍👦\n  next  line\n\nEnd';
    await route({ action: 'startTyping', text: notionSource, speed: 1, typoChance: 0, targetElement: true });
    await waitDone();
    assert.equal(await page.locator('#body').innerText(), 'LEFT' + notionSource + 'RIGHT');
    assert.equal(await page.locator('#title').innerText(), 'Keep this title');
    assert.equal(await page.locator('#unrelated').innerText(), 'Keep this block');
    assert.equal((await route({ action: 'resetTyping' })).success, false);
    assert.equal(await page.locator('#body').innerText(), 'LEFT' + notionSource + 'RIGHT');
    console.log('PASS Notion page-root focus edits only the selected leaf despite changing page controls');
    assert.equal((await route({ action: 'startInputNavigation' })).count, 3);
    await route({ action: 'navigateNext' });
    assert.equal((await route({ action: 'selectCurrentInput' })).success, true);
    await route({ action: 'startTyping', text: '!', speed: 1, typoChance: 0, targetElement: true });
    await waitDone();
    assert.equal(await page.locator('#unrelated').innerText(), 'Keep this block!');
    assert.equal(await page.locator('#title').innerText(), 'Keep this title');
    assert.equal(await page.locator('#body').innerText(), 'LEFT' + notionSource + 'RIGHT');
    console.log('PASS Navigate chooses Notion leaves without selecting the whole editing root');
    await page.locator('#body').evaluate(el => {
      el.textContent = 'Trailing';
      const range = document.createRange(); range.selectNodeContents(el); range.collapse(false);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await route({ action: 'startTyping', text: '\n😀\n\nEnd', speed: 1, typoChance: 0, targetElement: true });
    await waitDone();
    assert.equal(await page.locator('#body').innerText(), 'Trailing\n😀\n\nEnd');
    console.log('PASS Notion trailing newlines ignore only the editor-owned zero-width holder');
    await page.locator('#body').evaluate(el => {
      el.innerHTML = '<strong>Formatted</strong>';
      const range = document.createRange(); range.selectNodeContents(el.firstChild); range.collapse(false);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await route({ action: 'startTyping', text: '\n😀\n\nEnd', speed: 1, typoChance: 0, targetElement: true });
    await waitDone();
    assert.equal(await page.locator('#body').innerText(), 'Formatted\n😀\n\nEnd');
    assert.equal(await page.locator('#body strong').innerText(), 'Formatted\n😀\n\nEnd');
    console.log('PASS Notion formatted leaves retain exact text and formatting across trailing newlines');
    await page.locator('#body').evaluate(el => {
      el.textContent = 'Zero-width';
      const range = document.createRange(); range.selectNodeContents(el); range.collapse(false);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      window.zwspKeys = 0;
      el.addEventListener('keydown', event => {
        if (event.key !== '\u200b') return;
        window.zwspKeys++;
        const range = document.createRange(); range.selectNodeContents(el); range.collapse(false);
        getSelection().removeAllRanges(); getSelection().addRange(range);
      });
    });
    await route({ action: 'startTyping', text: '\n\u200bX', speed: 1, typoChance: 0, targetElement: true });
    let zwspProgress;
    for (let i = 0; i < 200; i++) {
      zwspProgress = await route({ action: 'getTypingProgress' });
      if (!zwspProgress.isTyping) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(zwspProgress.position, 1);
    assert.match(zwspProgress.error, /zero-width character as a line placeholder/);
    assert.equal(await page.evaluate(() => window.zwspKeys), 0, 'ambiguous input stops before dispatch');
    assert.equal(await page.locator('#body').innerText(), 'Zero-width\n\u200b');
    console.log('PASS ambiguous source ZWSP stops before dispatch or false progress in Notion');
    await page.goto(`http://127.0.0.1:${server.address().port}/search-like`);
    await route({ action: 'startTyping', text: 'XYZ', speed: 10, typoChance: 0, targetElement: true });
    await waitDone();
    assert.equal(await page.locator('#search').inputValue(), 'XYZ');
    console.log('PASS fallback skips file and hidden inputs before visible search field');
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    for (const field of ['input', 'textarea', 'rich']) {
      for (const value of ['A😀B', 'e\u0301', '🇨🇦', '👨‍👩‍👧‍👦']) {
        await prepare(field);
        await page.evaluate(field => {
          const el = document.getElementById(field);
          window.ptInputData = [];
          el.oninput = event => {
            window.ptInputData.push(event.data);
            el.dataset.model = el.value ?? el.textContent;
          };
        }, field);
        await route({ action: 'startTyping', text: value, speed: 10, typoChance: 0, targetElement: true });
        await waitDone();
        await verify(field, `abc${value}ghi`);
        const payloads = await page.evaluate(() => window.ptInputData);
        assert.deepEqual(payloads, [...new Intl.Segmenter(undefined, { granularity: 'grapheme' })
          .segment(value)].map(part => part.segment));
      }
      console.log(`PASS ${field}: complete Unicode graphemes and UTF-16 caret offsets`);
    }
    await prepare('input');
    await page.locator('#input').evaluate(el => {
      el.addEventListener('input', () => { el.value = 'rejected'; }, { once: true });
    });
    await route({ action: 'startTyping', text: 'XYZ', speed: 10, typoChance: 0, targetElement: true });
    let rejected;
    for (let i = 0; i < 100; i++) {
      rejected = await route({ action: 'getTypingProgress' });
      if (!rejected.isTyping) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.match(rejected.error, /changed or rejected/);
    assert.equal(rejected.position, 0);
    assert.equal(await page.locator('#input').inputValue(), 'rejected');
    console.log('PASS rejected input stops at first mismatch instead of false completion');
    await prepare('input');
    await route({ action: 'toggleFloatingUI' });
    await panel.locator('#textInput').fill('XYZ');
    await panel.locator('#typoChanceSlider').fill('0');
    await page.locator('#input').evaluate(el => {
      el.addEventListener('input', () => { el.value = 'rejected'; }, { once: true });
    });
    await panel.locator('#startTyping').click();
    await panel.locator('#status').filter({ hasText: 'The page changed or rejected the typed text.' }).waitFor();
    assert.match(await panel.locator('#status').getAttribute('class'), /error/);
    console.log('PASS floating UI shows asynchronous typing error');
    await prepare('input');
    await route({ action: 'startTyping', text: 'xxxxxxxx', speed: 200, typoChance: 0, targetElement: true });
    await assert.rejects(route({ action: 'startTyping', text: 'duplicate', targetElement: true }),
      /already running/);
    await route({ action: 'stopTyping' });
    // The first session may have accepted a character before Stop. Give the
    // restart its own known selection instead of assuming zero prior edits.
    await prepare('input');
    await route({ action: 'startTyping', text: 'NEW', speed: 10, typoChance: 0, targetElement: true });
    await waitDone();
    await new Promise(resolve => setTimeout(resolve, 300));
    await verify('input', 'abcNEWghi');
    console.log('PASS duplicate Start reports error and stopped session cannot leak into restart');
    await prepare('textarea');
    await worker.evaluate(tabId => chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] }, world: 'ISOLATED',
      func: () => { pasteTyper.typoCorrectionDelay = 1000; }
    }), tabId);
    await route({ action: 'startTyping', text: 'abcdefghij', speed: 10, typoChance: 1, targetElement: true });
    let beforeStop;
    for (let i = 0; i < 30; i++) {
      beforeStop = await page.locator('#textarea').inputValue();
      if (beforeStop !== 'abcDEFghi') break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.notEqual(beforeStop, 'abcDEFghi');
    // Single-line inputs intentionally never simulate typos. Use a textarea
    // and confirm that Stop interrupts the first correction's waiting period.
    assert.equal((await route({ action: 'getTypingProgress' })).position, 0);
    await route({ action: 'stopTyping' });
    const stoppedText = await page.locator('#textarea').inputValue();
    assert.equal(stoppedText, beforeStop);
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(await page.locator('#textarea').inputValue(), stoppedText);
    assert.equal((await route({ action: 'getTypingProgress' })).state, 'stopped');
    console.log('PASS Stop during typo correction causes no later field mutation');
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(async () => {
      const iframe = document.createElement('iframe');
      iframe.className = 'docs-texteventtarget-iframe';
      iframe.srcdoc = '<body contenteditable="true"></body>';
      document.body.appendChild(iframe);
      await new Promise(resolve => iframe.addEventListener('load', resolve, { once: true }));
      window.ptCanvasKeys = '';
      iframe.contentDocument.addEventListener('textInput', event => {
        window.ptCanvasKeys += event.data;
      });
      iframe.contentDocument.addEventListener('paste', event => {
        event.preventDefault(); window.ptCanvasKeys += event.clipboardData.getData('text/plain');
      });
      iframe.contentDocument.body.focus();
    });
    await route({ action: 'getTypingProgress' });
    await worker.evaluate(async tabId => chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] }, world: 'ISOLATED',
      func: () => { GoogleDocsAdapter.detect = () => true; }
    }), tabId);
    await route({ action: 'startTyping', text: 'A😀B', speed: 10, typoChance: 0, targetElement: true });
    await waitDone();
    assert.equal(await page.evaluate(() => window.ptCanvasKeys), 'A😀B');
    assert.equal((await route({ action: 'getTypingProgress' })).deliveryVerified, false);
    const canvasClear = await route({ action: 'resetTyping' });
    assert.equal(canvasClear.success, false);
    assert.match(canvasClear.error, /Clear is unavailable in Google Docs\/Slides/);
    assert.equal(await page.evaluate(() => window.ptCanvasKeys), 'A😀B');
    console.log('PASS canvas adapter sends complete graphemes and marks delivery unverified in fixture');
    const backspace = field => worker.evaluate(async ({ tabId, field }) => {
      const [injected] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] },
        world: 'ISOLATED', func: async field => new StandardInputAdapter()
          .simulateBackspace(document.getElementById(field)), args: [field] });
      return injected.result;
    }, { tabId, field });
    for (const field of ['input', 'textarea', 'rich']) {
      for (const start of [1, 3]) {
        await page.evaluate(({ field, start }) => {
          const el = document.getElementById(field); el.focus(); el.oninput = null; el.onkeyup = null;
          if (el.isContentEditable) {
            el.textContent = 'abc';
            const range = document.createRange();
            range.setStart(el.firstChild, start); range.setEnd(el.firstChild, 3);
            getSelection().removeAllRanges(); getSelection().addRange(range);
          } else { el.value = 'abc'; el.setSelectionRange(start, 3); }
        }, { field, start });
        assert.equal((await backspace(field)).success, true);
        assert.equal(await page.locator(`#${field}`).evaluate(el => el.value ?? el.textContent), start === 1 ? 'a' : 'ab');
      }
      console.log(`PASS ${field}: accepted caret and selected-range backspace`);
      for (const event of ['input', 'keyup']) {
        for (const defer of [false, true]) {
          await page.evaluate(({ field, event, defer }) => {
            const el = document.getElementById(field); el.focus();
            if (el.isContentEditable) {
              el.textContent = 'abc';
              const range = document.createRange(); range.selectNodeContents(el); range.collapse(false);
              getSelection().removeAllRanges(); getSelection().addRange(range);
            } else { el.value = 'abc'; el.setSelectionRange(3, 3); }
            el.oninput = null; el.onkeyup = null;
            el['on' + event] = () => {
              const restore = () => { if (el.isContentEditable) el.textContent = 'abc'; else el.value = 'abc'; };
              if (defer) queueMicrotask(restore); else restore();
            };
          }, { field, event, defer });
          const result = await backspace(field);
          assert.equal(result.success, false, `${field} ${event} deferred=${defer}: restored deletion must fail`);
          assert.match(result.error, /changed or rejected/);
          assert.equal(await page.locator(`#${field}`).evaluate(el => el.value ?? el.textContent), 'abc');
        }
      }
      console.log(`PASS ${field}: restored backspace rejected after input/keyup handlers and microtasks`);
    }
  } finally {
    await context?.close(); server.close(); fs.rmSync(scratch, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
