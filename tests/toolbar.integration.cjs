// Exercise Chrome's actual action popup, including the temporary activeTab grant.
// All page responses are local fixtures. No host permissions added to the build.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { disposableExtension } = require('./disposableExtension.cjs');

async function until(read, matches) {
  let value;
  for (let i = 0; i < 100; i++) {
    value = await read();
    if (matches(value)) return value;
    await delay(50);
  }
  throw Error('Popup did not reach ' + matches + '. Last value: ' + JSON.stringify(value));
}

async function openPopup(t, url, body, focus) {
  const { context, cdp, id } = await disposableExtension(t);
  await context.route('**/*', route => route.request().url() === url
    ? route.fulfill({ contentType: 'text/html; charset=utf-8', body })
    : route.abort());
  const page = await context.newPage();
  await page.goto(url);
  if (focus) await focus(page);
  const tabs = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const tab = tabs.targetInfos.find(info => info.url === url);
  await cdp.send('Extensions.triggerAction', { id, targetId: tab.targetId });
  const popup = await until(async () => (await cdp.send('Target.getTargets')).targetInfos
    .find(info => info.url === 'chrome-extension://' + id + '/popup.html'), Boolean);

  // The toolbar popup is not a normal tab in Playwright.
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: popup.targetId });
  let sequence = 0;
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => finish(reject, Error('No popup reply to ' + method)), 5000);
    function finish(callback, value) {
      clearTimeout(timer);
      cdp.off('Target.receivedMessageFromTarget', receive);
      callback(value);
    }
    function receive(event) {
      if (event.sessionId !== sessionId) return;
      const message = JSON.parse(event.message);
      if (message.id !== id) return;
      if (message.error) finish(reject, Error(message.error.message));
      else finish(resolve, message.result);
    }
    cdp.on('Target.receivedMessageFromTarget', receive);
    cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) })
      .catch(error => finish(reject, error));
  });
  async function read(expression) {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw Error(result.description);
    return result.value;
  }
  const text = selector => read('document.querySelector("' + selector + '")?.innerText');
  async function click(selector) {
    const point = await read('(() => { const el = document.querySelector("' + selector + '");' +
      'el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect();' +
      'return { x: r.x + r.width/2, y: r.y + r.height/2 }; })()');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point });
    }
  }
  const destination = await until(() => text('#elementInfo'), s => s && !s.includes('Checking'));
  assert.equal(await text('#speedValue'), '10ms');
  assert.equal(await text('#typoChanceValue'), '0%');
  async function enter(value) {
    await click('#textInput');
    await send('Input.insertText', { text: value });
    assert.equal(await read('document.querySelector("#textInput").value'), value);
  }
  return { page, destination, enter, click, text, status: () => text('#status') };
}

test('toolbar: ambiguous destination keeps both fields intact until Select', async t => {
  const { page, destination, enter, click, status, text } = await openPopup(t, 'http://127.0.0.1/form',
    '<input id="search" type="search" value="keep"><form><textarea id="notes"></textarea></form>');
  assert.match(destination, /2 fields found/i);
  await enter('REF-4829');
  await click('#startTyping');
  await until(status, s => /Navigate|choose/i.test(s));
  assert.equal(await page.locator('#search').inputValue(), 'keep');
  assert.equal(await page.locator('#notes').inputValue(), '');
  await click('#findInputs');
  await until(() => text('#findInputs'), s => s === 'Exit');
  await page.locator('#notes.paste-typer-input-selected').waitFor();
  await click('#selectInput');
  await until(() => text('#elementInfo'), s => /Selected/i.test(s));
  await click('#startTyping');
  await until(status, s => /Typing complete/i.test(s));
  assert.equal(await page.locator('#notes').inputValue(), 'REF-4829');
  assert.equal(await page.locator('#search').inputValue(), 'keep');
});

test('toolbar: Docs-style keyboard iframe receives multiline text with an unverified delivery notice', async t => {
  const { page, destination, enter, click, status } = await openPopup(t,
    'https://docs.google.com/document/d/local-fixture/edit',
    '<div id="docs-editor"></div><div id="result"></div><iframe class="docs-texteventtarget-iframe"></iframe>',
    async page => {
      await page.evaluate(() => {
        const sink = document.querySelector('iframe').contentDocument.createElement('div');
        sink.contentEditable = 'true';
        sink.textContent = 'Type';
        sink.ownerDocument.body.append(sink);
        const result = document.querySelector('#result');
        sink.addEventListener('textInput', e => { if (e.data.length === 1) result.textContent += e.data; });
        sink.addEventListener('keydown', e => { if (e.key === 'Enter') result.textContent += '\n'; });
        sink.addEventListener('paste', e => { result.textContent += e.clipboardData.getData('text/plain'); });
      });
      await page.frameLocator('iframe').locator('div').click();
    });
  assert.match(destination, /Google Docs/);
  const source = 'A中文\n👨‍👩‍👧‍👦e\u0301';
  await enter(source);
  await click('#startTyping');
  await until(status, s => /Check the document/i.test(s));
  assert.equal(await page.locator('#result').textContent(), source);
});

test('toolbar: Notion-style page preserves the title and adjacent block', async t => {
  const { page, destination, enter, click, status } = await openPopup(t,
    'https://www.notion.so/local-fixture',
    '<div contenteditable="true" data-content-editable-root="true" role="group">' +
    '<h1 data-content-editable-leaf="true" contenteditable="true">Keep title</h1>' +
    '<div id="body" data-content-editable-leaf="true" contenteditable="true">LEFT|RIGHT</div>' +
    '<div id="other" data-content-editable-leaf="true" contenteditable="true">Keep block</div></div>',
    async page => {
      await page.locator('#body').click();
      await page.locator('#body').evaluate(el => getSelection().setBaseAndExtent(el.firstChild, 4, el.firstChild, 5));
    });
  assert.match(destination, /Selected/);
  const source = '中文🌱';
  await enter(source);
  await click('#startTyping');
  await until(status, s => /Typing complete/i.test(s));
  assert.equal(await page.locator('h1').innerText(), 'Keep title');
  assert.equal(await page.locator('#body').innerText(), 'LEFT' + source + 'RIGHT');
  assert.equal(await page.locator('#other').innerText(), 'Keep block');
});
