const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { disposableExtension } = require('../tests/disposableExtension.cjs');
const { createSurvey } = require('./server.cjs');

const form = 'https://docs.google.com/forms/d/e/1FAIpQLScUSMcjwsqENgNT_7UTTrOK9qDCC8hAjzj4yEua6ZNjcKyEnw/viewform';

test('uninstall opens the public form once without identifiers', {
  skip: process.env.PT_LIVE_FORM !== '1' && 'Set PT_LIVE_FORM=1 to visit the public survey'
}, async t => {
  const { context, cdp, id } = await disposableExtension(t);
  // Chrome can create the new tab after the initial request has started.
  // Check the resulting page and its address rather than relying on that event.
  const opened = [];
  context.on('page', page => opened.push(page));
  await context.route('**/*', route => route.request().method() === 'GET' ? route.continue() : route.abort());
  const [page] = await Promise.all([
    context.waitForEvent('page', { timeout: 20000 }),
    cdp.send('Extensions.uninstall', { id })
  ]);
  await page.waitForURL(form, { waitUntil: 'domcontentloaded', timeout: 30000 });
  // Signed-out, read-only check. No test answers go into the response sheet.
  await page.getByText('Paste Typer feedback', { exact: true }).first().waitFor({ timeout: 15000 });
  assert.equal(page.url(), form);
  assert.equal(opened.length, 1);
  assert.equal(await page.getByRole('radio').count(), 8);
  // Optional domain and optional free-text comment.
  assert.equal(await page.getByRole('textbox').count(), 2);
  assert.ok(await page.getByRole('button', { name: 'Submit', exact: true }).isEnabled());
});

for (const enabled of [false, true]) {
  test('Chrome uninstall with survey ' + (enabled ? 'enabled on loopback' : 'disabled'), async t => {
    const db = new DatabaseSync(':memory:');
    const server = createSurvey(db);
    const visits = [];
    server.on('request', req => {
      if (req.method === 'GET' && req.url.startsWith('/uninstall')) visits.push(req.url);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.close(); db.close(); });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const url = origin + '/uninstall';
    const { context, cdp, id } = await disposableExtension(t, dir => {
      const file = path.join(dir, 'background.js');
      const code = fs.readFileSync(file, 'utf8');
      assert.ok(code.includes(form));
      fs.writeFileSync(file, code.replace(form, enabled ? url : ''));
    });
    const installed = async () => (await cdp.send('Extensions.getExtensions')).extensions.some(e => e.id === id);
    assert.ok(await installed());
    assert.deepEqual(visits, []);
    const opened = [];
    context.on('page', page => opened.push(page));
    await cdp.send('Extensions.uninstall', { id });
    assert.equal(await installed(), false);
    if (!enabled) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      assert.equal(opened.length, 0);
      assert.deepEqual(visits, []);
      return;
    }
    const page = opened[0] || await context.waitForEvent('page');
    await page.waitForURL(url);
    assert.deepEqual(visits, ['/uninstall']);
    assert.deepEqual(db.prepare('SELECT * FROM votes').all(), []);
    await page.getByLabel('It worked. I only needed it once.').check();
    await page.getByRole('button', { name: 'Send feedback' }).click();
    await page.waitForURL(origin + '/thanks');
    await page.reload();
    assert.deepEqual(db.prepare('SELECT reason, count FROM votes').all().map(row => ({ ...row })),
      [{ reason: 'once', count: 1 }]);
    assert.equal(opened.length, 1);
  });
}
