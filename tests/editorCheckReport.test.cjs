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

test('older editor-only results do not guess which page hosted the editor', () => {
  const report = exportReport(expected, { origin: 'https://old.example' });
  assert.match(report, /Editor origin — https:\/\/old\.example/);
  assert.doesNotMatch(report, /Host origin|top-level page/);
});

test('embedded checks replay from the host and distinguish a direct visit to the same editor', () => {
  const hostUrl = 'https://host.example/private/outer?account=secret#case';
  const editorUrl = 'https://name:password@edit.example/private/inner?session=secret#draft';
  const embedded = exportReport(expected, { hostUrl, editorUrl, embedded: true });
  assert.match(embedded, /Host origin — https:\/\/host\.example\n/);
  assert.match(embedded, /Editor origin — https:\/\/edit\.example\n/);
  assert.match(embedded, /1\. Open the host page[^\n]*https:\/\/host\.example/);
  assert.match(embedded, /2\.[^\n]*embedded[^\n]*focus an empty/i);
  assert.match(embedded, /allow[^\n]*current[^\n]*site[^\n]*refocus/i);
  assert.doesNotMatch(embedded, /private|outer|inner|password|secret|#case|#draft/);
  const direct = exportReport(expected, { hostUrl: editorUrl, editorUrl, embedded: false });
  assert.match(direct, /top-level page/i);
  assert.doesNotMatch(direct, /embedded editor|host\.example/);
  const sameOrigin = exportReport(expected, { hostUrl, editorUrl: hostUrl, embedded: true });
  assert.match(sameOrigin, /2\.[^\n]*embedded/i);
});

test('optional paths and a one-line field note reproduce a specific page without URL secrets', () => {
  const context = {
    hostUrl: 'https://name:password@host.example/test/feedback?account=secret#case',
    editorUrl: 'https://name:password@edit.example/widgets/form?session=secret#draft',
    embedded: true, includePaths: true,
    fieldNote: '  Expand form.\n Choose “Feedback”.\u202e\x00  '
  };
  const report = exportReport(expected, context);
  assert.match(report, /Host page — https:\/\/host\.example\/test\/feedback\n/);
  assert.match(report, /Editor frame — https:\/\/edit\.example\/widgets\/form\n/);
  assert.match(report, /Field \/ setup — Expand form\. Choose “Feedback”\.\n/);
  assert.doesNotMatch(report, /password|account|secret|#case|#draft|\u202e|\x00/);
  const long = exportReport(expected, { fieldNote: 'x'.repeat(250) + 'tail' });
  assert.match(long, /Field \/ setup — x{1,200}\n/);
  assert.doesNotMatch(long, /tail/);
  const local = exportReport(expected, { hostUrl: 'file:///private/case', editorUrl: 'about:blank', embedded: true, includePaths: true });
  assert.doesNotMatch(local, /file:|private|about:blank/);
});

test('the replay identifies the simulated key and readback for each type of editor', () => {
  for (const [target, key, readback] of [
    ['Text input', 'Space', /field value/i], ['Search input', 'Space', /field value/i],
    ['Textarea', 'Enter', /field value/i],
    ['Contenteditable', 'Shift\\+Enter', /rendered text/i],
    ['ProseMirror', 'Shift\\+Enter', /logical paragraph/i]
  ]) {
    const sample = key === 'Space' ? 'Café🙂 Line B' : expected;
    const report = exportReport(sample, {}, { target, expected: sample, actual: sample });
    assert.match(report, /simulated key/i);
    assert.match(report, new RegExp('Café🙂[^\\n]*' + key + '[^\\n]*Line B'));
    assert.match(report, readback);
    assert.match(report, /500 ms/);
  }
});

test('an incomplete check exports the attempted fixed prefix and reason without a final result', () => {
  const result = { target: 'ProseMirror', expected, status: 'incomplete', attempted: 5, reason: 'unsupported-structure', actual: null };
  const report = exportReport(null, {}, result);
  assert.match(report, /^Incomplete$/m);
  assert.match(report, /5 of 12 code points/);
  assert.match(report, /Attempted sample\n"Café🙂"\n/);
  assert.match(report, /Reason — [^\n]*unsupported/i);
  assert.doesNotMatch(report, /500 ms|^Pass$|^Fail$|^Actual$|^Missing /m);
  const unknown = exportReport(null, {}, { ...result, reason: 'private exception', actual: 'field secret' });
  assert.doesNotMatch(unknown, /private exception|field secret/);
  assert.match(unknown, /Reason — /);
});
