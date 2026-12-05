const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const runtimeFiles = [
  'background.js', 'content.js', 'floating-ui.js', 'frameRouter.js', 'popup.js', 'settings.js',
  ...fs.readdirSync(path.join(root, 'content')).filter(name => name.endsWith('.js')).map(name => 'content/' + name)
];

// Users see thrown and returned error strings in the popup and floating panel,
// so they must be English like the rest of the UI. Comments may stay as they are.
test('user-facing strings in runtime code are English', () => {
  const offenders = [];
  for (const file of runtimeFiles) {
    fs.readFileSync(path.join(root, file), 'utf8').split('\n').forEach((line, index) => {
      const code = line.trimStart().startsWith('*') || line.trimStart().startsWith('/*') ? '' : line.replace(/\s\/\/.*$|^\s*\/\/.*$/, '');
      if (/(['"`])[^'"`]*[　-鿿＀-￯][^'"`]*\1/.test(code)) offenders.push(`${file}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});
