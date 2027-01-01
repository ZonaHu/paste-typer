// PT_TEST_DEPS points at the disposable Playwright installation used by the other browser suites.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(path.join(process.env.PT_TEST_DEPS, 'node_modules/playwright'));
const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-typer-rows-'));
const extension = path.join(temp, 'extension');
fs.mkdirSync(extension);
for (const name of fs.readdirSync(root)) {
  if (name === 'content' || name === 'rows' || /\.(js|html|json|png)$/.test(name))
    fs.cpSync(path.join(root, name), path.join(extension, name), { recursive: true });
}
const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json')));
manifest.host_permissions = ['http://127.0.0.1/*'];
fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
const html = `<nav><input aria-label="Search"></nav><form>
<label>First name<input name="first"></label><label>Notes<textarea id="notes"></textarea></label>
<div contenteditable="true" aria-label="Summary editor"></div>
<input type="email" aria-label="Contact email" value="old@example.invalid">
<input type="number" aria-label="Quantity" value="5">
<input type="password" aria-label="Password"><button>Submit</button></form>
<script>
window.submits = 0; window.keys = []; window.changes = [];
document.querySelector('form').onsubmit = e => { e.preventDefault(); window.submits++; };
document.addEventListener('keydown', e => window.keys.push(e.target.id || e.target.name));
document.addEventListener('change', e => window.changes.push(e.target.id || e.target.name));
notes.addEventListener('beforeinput', e => { if (e.data && Array.from(e.data).length > 1) e.preventDefault(); });
</script>`;
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); });
(async () => {
  let context;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port + '/application';
    context = await chromium.launchPersistentContext(path.join(temp, 'profile'), {
      headless: true, channel: 'chrome', ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging']
    });
    context.setDefaultTimeout(3500);
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });
    const page = context.pages()[0]; await page.goto(url);
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const tab = await worker.evaluate(async url => (await chrome.tabs.query({})).find(t => t.url === url).id, url);
    const popup = await context.newPage();
    await popup.addInitScript(tab => { chrome.tabs.query = async () => [{ id: tab }]; }, tab);
    await popup.goto(`chrome-extension://${id}/popup.html`);
    assert.equal(await popup.getByRole('button', { name: 'Fill rows', exact: true }).count(), 1,
      'the regular toolbar popup opens row filling');
    const opened = context.waitForEvent('page');
    await popup.getByRole('button', { name: 'Fill rows', exact: true }).click();
    const panel = await opened;
    const upload = () => panel.locator('#file').setInputFiles({ name:'rows.csv', mimeType:'text/csv',
      buffer:Buffer.from('Name,Summary,Unused\r\nIris,"Two, words",skip\r\nJosé,丝😀,skip\r\nLéa,,skip\r\n') });
    await page.locator('form').evaluate(form => {
      form.insertAdjacentHTML('beforeend',
        '<div contenteditable="true" aria-label="Document body"><p data-block-id="one">Keep this block</p></div>');
    });
    const help = panel.getByRole('link', { name: /Setup help/ });
    assert.equal(await help.count(), 0, 'setup help stays out of the way until columns need matching');
    await upload();
    const map = panel.locator('#mapping select');
    await help.waitFor();
    // Serve the service page locally so the test never reaches or counts on the live site.
    await context.route('https://pastetyper.pages.dev/**', route => route.fulfill({ contentType: 'text/html', body: 'setup' }));
    const helpOpened = context.waitForEvent('page');
    await help.click();
    const helpPage = await helpOpened;
    await helpPage.waitForURL('https://pastetyper.pages.dev/setup/?src=extension');
    await helpPage.close();
    assert.equal(await map.count(), 3, 'opening setup help keeps the imported file and mapping step');
    await map.nth(0).selectOption({ label:'First name' }); await map.nth(1).selectOption({ label:'Notes' });
    assert.ok(!(await map.first().innerText()).includes('Password'));
    assert.equal(await map.first().getByRole('option', { name: 'Document body' }).count(), 0,
      'whole-field replacement must exclude block editors');
    await panel.locator('#saveMap').click();
    const fill = panel.locator('#fillRow');
    await fill.waitFor();
    assert.equal(await help.count(), 0, 'setup help is hidden while filling rows');
    const done = async n => { await fill.click(); await panel.locator('#status').filter({hasText:'Filled row '+n+' of 3'}).waitFor(); };
    await done(1);
    assert.equal(await page.locator('[name=first]').inputValue(),'Iris');
    assert.equal(await page.locator('#notes').inputValue(),'Two, words');
    assert.ok((await page.evaluate(() => keys)).every(k => k === 'notes'));
    assert.ok((await page.evaluate(() => keys)).length > 0, 'the rejected whole value used actual keystroke events');
    assert.equal(await page.locator('nav input').inputValue(),'');
    const changes = await page.evaluate(() => window.changes); assert.ok(changes.includes('first') && changes.includes('notes'));
    await page.reload();
    await page.locator('#notes').evaluate(el => el.disabled = true);
    await fill.click(); await panel.locator('#status').filter({hasText:/Notes|Summary/i}).waitFor();
    assert.equal(await page.locator('[name=first]').inputValue(),'', 'preflight before the first write');
    await page.goto(url+'-other'); await fill.click();
    await panel.locator('#status').filter({hasText:/page|form/i}).waitFor(); assert.equal(await page.locator('[name=first]').inputValue(),'');
    await page.goto(url); await done(2); assert.equal(await page.locator('#notes').inputValue(),'丝😀');
    await done(3); assert.equal(await page.locator('[name=first]').inputValue(),'Léa'); assert.equal(await page.locator('#notes').inputValue(),'');
    assert.equal(await fill.isDisabled(),true); assert.equal(await page.evaluate(() => window.submits),0);
    await upload(); await done(1); // A new import with the same headers reuses the saved mapping.
    // Some controlled inputs accept the input event but revert on change.
    await page.reload();
    await page.evaluate(() => {
      const first = document.querySelector('[name=first]');
      first.addEventListener('change', () => { if (!window.keys.includes('first')) first.value = ''; });
    });
    await done(2);
    assert.equal(await page.locator('[name=first]').inputValue(), 'José');
    assert.ok(await page.evaluate(() => window.keys.includes('first')));

    // Later columns can invalidate earlier ones. Keep the cursor on the row and let the user retry.
    await page.reload();
    await page.evaluate(() => {
      const first = document.querySelector('[name=first]');
      first.addEventListener('change', () => { setTimeout(() => { first.value = ''; }, 8); }, { once:true });
    });
    await fill.click();
    await panel.locator('#status[data-error="true"]').waitFor();
    assert.equal(await fill.innerText(), 'Fill row 3');
    await done(3);
    // Numeric sanitization must not erase an existing value or partially fill the row.
    await panel.locator('#editMap').click();
    await map.nth(1).selectOption({label:'Quantity'});
    await panel.locator('#saveMap').click();
    await panel.locator('#rowNumber').fill('1');
    await fill.click(); await panel.locator('#status[data-error="true"]').waitFor();
    assert.equal(await page.locator('input[type=number]').inputValue(), '5');
    assert.equal(await page.locator('[name=first]').inputValue(), 'Léa');
    await panel.locator('#forget').click();
    await panel.locator('#mapping select').first().waitFor();
    assert.ok((await panel.locator('#mapping select').evaluateAll(els => els.map(el => el.value))).every(v => v === ''));
    const saved = await worker.evaluate(() => chrome.storage.local.get(null));
    assert.ok(!Object.keys(saved).some(k => k.startsWith('rowMapping:')));
    await map.nth(0).selectOption({ label:'First name' });
    await map.nth(1).selectOption({ label:'First name' });
    await panel.locator('#saveMap').click();
    await panel.locator('#status').filter({hasText:'only once'}).waitFor();
    await map.nth(1).selectOption({ label:'Summary editor' });
    await panel.locator('#saveMap').click();
    await panel.locator('#rowNumber').fill('1');
    await done(1);
    assert.equal(await page.locator('[contenteditable]').innerText(), 'Two, words');
    const stored = await worker.evaluate(() => chrome.storage.local.get(null));
    assert.ok(Object.keys(stored).some(k => k.startsWith('rowMapping:')));
    assert.ok(!JSON.stringify(stored).includes('Two, words'));

    // Stop a long typed fallback and retry the same row; the partial prefix must be replaced.
    const longValue = 'A😀'.repeat(50);
    await panel.locator('#file').setInputFiles({name:'retry.csv', mimeType:'text/csv',
      buffer:Buffer.from('Name,Summary,Unused\nOne,' + longValue + ',skip')});
    await panel.getByRole('button',{name:'Fill row 1',exact:true}).waitFor();
    await fill.click();
    await page.waitForFunction(() => document.querySelector('[contenteditable]').textContent.startsWith('A'));
    await panel.locator('#stop').click();
    await panel.locator('#status[data-error="true"]').waitFor();
    assert.equal(await fill.innerText(), 'Fill row 1');
    await fill.click();
    await panel.locator('#status').filter({hasText:'Filled row 1 of 1'}).waitFor();
    assert.equal(await page.locator('[contenteditable]').innerText(),longValue);
    // Native email controls have no selectionStart. A rejected replacement still gets a typed retry.
    await panel.locator('#editMap').click();
    await map.nth(1).selectOption({label:'Contact email'});
    await panel.locator('#saveMap').click();
    await page.locator('input[type=email]').evaluate(el => {
      el.addEventListener('beforeinput', e => { if (e.inputType === 'insertReplacementText') e.preventDefault(); });
    });
    await panel.locator('#file').setInputFiles({name:'email.csv', mimeType:'text/csv',
      buffer:Buffer.from('Name,Summary,Unused\nOne,new@example.invalid,skip')});
    await panel.getByRole('button',{name:'Fill row 1',exact:true}).click();
    await panel.locator('#status').filter({hasText:'Filled row 1 of 1'}).waitFor();
    assert.equal(await page.locator('input[type=email]').inputValue(), 'new@example.invalid');
    // Accessible names can refer to the current value, even to the editable element itself.
    await page.locator('form').evaluate(form => {
      form.insertAdjacentHTML('beforeend',
        '<div id="comment" contenteditable="true" aria-labelledby="comment"><span id="commentText">Private note</span></div>' +
        '<input name="reference" aria-labelledby="commentText">');
    });
    await panel.locator('#editMap').click();
    await map.first().waitFor();
    assert.ok(!(await map.first().innerText()).includes('Private note'), 'editable text must stay out of field labels');
    await map.nth(0).selectOption({ label: 'comment' });
    await map.nth(1).selectOption({ label: 'reference' });
    await panel.locator('#saveMap').click();
    await fill.waitFor();
    assert.ok(!JSON.stringify(await worker.evaluate(() => chrome.storage.local.get(null))).includes('Private note'),
      'saved field identifiers must exclude current form values');
    // A page can reuse the same DOM node for another field during an edit.
    await panel.locator('#file').setInputFiles({ name: 'candidate.csv', mimeType: 'text/csv',
      buffer: Buffer.from('Candidate\nAna') });
    await map.first().selectOption({ label: 'First name' });
    await panel.locator('#saveMap').click();
    for (const event of ['focus', 'beforeinput', 'keydown']) {
      await page.reload();
      const field = page.locator('form input').first();
      await field.evaluate((el, event) => {
        if (event === 'keydown') el.addEventListener('beforeinput', e => {
          if (e.inputType === 'insertReplacementText') e.preventDefault();
        });
        el.addEventListener(event, () => {
          if (event === 'beforeinput') el.name = 'different-field';
          else el.type = 'password';
        }, { once: true });
      }, event);
      await fill.click();
      await panel.locator('#controls:enabled').waitFor();
      assert.equal(await field.inputValue(), '', 'a changed target must receive no write after ' + event);
      assert.equal(await panel.locator('#status').getAttribute('data-error'), 'true');
      assert.match(await panel.locator('#status').innerText(), /Candidate/);
      assert.equal(await fill.innerText(), 'Fill row 1');
    }
    // The same visible words can have different line-breaking behavior.
    const mixedSpaces = 'Jean\u00a0Luc Martin';
    const otherSpaces = 'Jean Luc\u00a0Martin';
    const regularSpaces = '  Jean  Luc ';
    const renderedSpaces = '\u00a0\u00a0Jean\u00a0\u00a0Luc\u00a0';
    await page.reload();
    const richField = page.getByLabel('Summary editor');
    const nativeField = page.getByLabel('First name');
    await richField.evaluate((el, text) => { el.textContent = text; }, otherSpaces);
    await nativeField.fill(otherSpaces);
    await panel.locator('#file').setInputFiles({ name: 'spaces.csv', mimeType: 'text/csv',
      buffer: Buffer.from('Rich,Native\n' + [mixedSpaces, mixedSpaces, regularSpaces, regularSpaces, regularSpaces]
        .map(s => [s, s].join(',')).join('\n')) });
    await map.nth(0).selectOption({ label: 'Summary editor' });
    await map.nth(1).selectOption({ label: 'First name' });
    await panel.locator('#saveMap').click();
    for (const [row, expectedRich, expectedNative, counts] of [
      [1, mixedSpaces, mixedSpaces, 'Direct: 1. Typed: 1. Already matched: 0.'],
      [2, mixedSpaces, mixedSpaces, 'Direct: 0. Typed: 0. Already matched: 2.'],
      [3, regularSpaces, regularSpaces, 'Direct: 1. Typed: 1. Already matched: 0.'],
      [4, renderedSpaces, regularSpaces, 'Direct: 0. Typed: 0. Already matched: 2.'],
      [5, renderedSpaces, regularSpaces, 'Direct: 0. Typed: 1. Already matched: 1.'],
    ]) {
      if (row === 4) await richField.evaluate((el, text) => { el.innerHTML = '<span></span>'; el.firstChild.textContent = text; }, renderedSpaces);
      if (row === 5) await richField.evaluate(el => {
        el.textContent = '';
        el.addEventListener('change', () => { el.textContent = el.textContent.replace(/ /g, '\u00a0'); }, { once: true });
      });
      await fill.click();
      await panel.locator('#controls:enabled').waitFor();
      assert.equal(await panel.locator('#status').innerText(), `Filled row ${row} of 5. ${counts}`);
      assert.equal(await richField.textContent(), expectedRich);
      assert.equal(await nativeField.inputValue(), expectedNative);
    }
    console.log('PASS toolbar, saved mapping, fast inputs, grapheme fallback, empty cells, preflight, page binding and retry');
  } finally { await context?.close(); server.close(); fs.rmSync(temp,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exitCode=1;});
