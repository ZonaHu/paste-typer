// Real HTML form submission. No persisted responses or external endpoints.
const { chromium } = require(require('node:path').join(process.env.PT_TEST_DEPS, 'node_modules/playwright'));
const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createSurvey } = require('./server.cjs');

test('Chrome can submit a reason and refresh the receipt without voting twice', async t => {
  const db = new DatabaseSync(':memory:');
  const server = createSurvey(db);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); db.close(); });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.goto(origin + '/uninstall');
  await page.getByLabel('It worked. I only needed it once.').check();
  await page.getByRole('button', { name: 'Send feedback' }).click();
  assert.equal(page.url(), origin + '/thanks');
  await page.reload();
  assert.deepEqual({ ...db.prepare('SELECT reason, count FROM votes').get() }, { reason: 'once', count: 1 });
});
