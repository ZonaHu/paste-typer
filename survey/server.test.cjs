const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createSurvey } = require('./server.cjs');

test('a visit is not a vote, only a single known reason can increment a daily counter', async t => {
  const db = new DatabaseSync(':memory:');
  const server = createSurvey(db);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); db.close(); });
  const url = 'http://127.0.0.1:' + server.address().port + '/uninstall';
  const rows = () => db.prepare('SELECT * FROM votes').all();
  const page = await fetch(url);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('set-cookie'), null);
  assert.equal((html.match(/name="reason"/g) || []).length, 8);
  assert.doesNotMatch(html, /<script|<textarea|https?:\/\//i);
  const submit = (body, origin = new URL(url).origin) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', origin },
    body, redirect: 'manual'
  });
  for (const body of ['', 'reason=anything', 'reason=once&reason=slow', 'reason=once&url=private', 'a'.repeat(200)]) {
    assert.ok((await submit(body)).status >= 400);
  }
  assert.equal((await submit('reason=once', 'https://other.example')).status, 403);
  assert.deepEqual(rows(), []);
  for (let i = 0; i < 2; i++) {
    const result = await submit('reason=once');
    assert.equal(result.status, 303);
    assert.equal(result.headers.get('location'), '/thanks');
  }
  assert.equal((await fetch(new URL('/thanks', url))).status, 200);
  assert.equal((await fetch(new URL('/votes', url))).status, 404);
  assert.equal(rows().length, 1);
  assert.deepEqual({ ...rows()[0] }, { day: new Date().toISOString().slice(0, 10), reason: 'once', count: 2 });
});
