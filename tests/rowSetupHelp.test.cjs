const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../rows/panel.html'), 'utf8');
const setup = html.match(/<section id="setup"[\s\S]*?<\/section>/)[0];

test('mapping step links to the paid setup service with a fixed URL and states the price', () => {
  const links = setup.match(/<a\b[^>]*>[\s\S]*?<\/a>/g) || [];
  assert.equal(links.length, 1);
  assert.match(links[0], /href="https:\/\/pastetyper\.pages\.dev\/setup\/\?src=extension"/);
  assert.match(links[0], /target="_blank"/);
  assert.match(links[0], /rel="noopener noreferrer"/);
  assert.match(links[0], /C\$79/);
  assert.match(setup, /Fill rows is free/);
});

test('the setup link appears only in the mapping step', () => {
  assert.equal(html.split('pastetyper.pages.dev').length, 2);
  const script = fs.readFileSync(path.join(__dirname, '../rows/panel.js'), 'utf8');
  assert.ok(!script.includes('pastetyper.pages.dev'), 'the URL must not be built from page or file data');
});
