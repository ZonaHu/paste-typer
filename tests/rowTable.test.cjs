const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRowTable } = require('../rows/table.js');
test('CSV preserves quoted commas, newlines, escaped quotes, Unicode and empty values', () => {
  assert.deepEqual(parseRowTable('\uFEFFName,Notes,Code\r\nZoë,"a,b\r\n""yes""",001\r\n林,,\r\n'), {
    headers: ['Name','Notes','Code'], rows: [['Zoë','a,b\n"yes"','001'],['林','','']]
  });
});
test('TSV supports spreadsheet cells containing commas', () => {
  assert.deepEqual(parseRowTable('Name\tNotes\nAna\tone,two'), {headers:['Name','Notes'],rows:[['Ana','one,two']]});
});
test('ambiguous headers, malformed quoting, and uneven rows require correction', () => {
  for (const text of ['A,A\n1,2', 'A,\n1,2','A,B\n1', 'A\n"unclosed', 'A\na"b', 'A\n"a"b', 'A,B\n'])
    assert.throws(()=>parseRowTable(text), Error);
});
