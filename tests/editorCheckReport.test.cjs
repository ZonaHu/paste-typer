const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const reportPath = path.join(__dirname, '..', 'content', 'editorCheckReport.js');
const expected = 'Café🙂\nLine B';
const scope = vm.createContext({ URL });
vm.runInContext(fs.readFileSync(reportPath, 'utf8'), scope);
function exportReport(actual, context, result = { target: 'Textarea', expected, actual }) {
  return scope.PTEditorCheckReport.toText(result, context);
}

test('a matching demo report identifies the selected case and how to repeat it', () => {
  const report = exportReport(expected, { scenario: 'Healthy editor' });
  assert.match(report, /Pass/);
  assert.match(report, /choose “Healthy editor”/i);
  assert.match(report, /Run check/);
  assert.match(report, /Expected\n"Café🙂\\nLine B"/);
  assert.match(report, /Actual\n"Café🙂\\nLine B"/);
});

test('a dropped line break or emoji is reported at its character position', () => {
  const newline = exportReport('Café🙂Line B');
  assert.match(newline, /Fail/);
  assert.match(newline, /Missing "\\n" at expected character 6/);
  const emoji = exportReport('Café\nLine B');
  assert.match(emoji, /Missing "🙂" at expected character 5/);
});

test('separate changes stay separate and unexpected characters have actual positions', () => {
  const report = exportReport('Caf!🙂\nLine XB');
  assert.match(report, /Missing "é" at expected character 4/);
  assert.match(report, /Unexpected "!" at actual character 4/);
  assert.match(report, /Unexpected "X" at actual character 12/);
});

test('a single-line result describes its tested scope and gives real popup steps', () => {
  const result = { target: 'Text input', expected: 'Café🙂 Line B', actual: 'Café🙂 Line B' };
  const report = exportReport(result.actual, { version: '1.4.0', origin: 'https://user:secret@editor.test/private/record?q=secret#fragment' }, result);
  assert.match(report, /single.line/i);
  assert.doesNotMatch(report, /multiline/i);
  assert.match(report, /Text input/);
  assert.match(report, /1\.4\.0/);
  assert.match(report, /https:\/\/editor\.test/);
  assert.doesNotMatch(report, /user|secret|private\/record|fragment/);
  assert.match(report, /focus an empty/i);
  assert.match(report, /Check editor/);
  assert.doesNotMatch(report, /qa\/demo\.html/);
});

test('a local file location is omitted from the exported reproduction', () => {
  const report = exportReport(expected, { origin: 'file:///Users/owner/confidential.html' });
  assert.doesNotMatch(report, /owner|confidential|file:\/\//);
});
