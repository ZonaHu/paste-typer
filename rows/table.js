// CSV/TSV from spreadsheet exports. Keep cell text verbatim, including leading zeroes.
function parseRowTable(source) {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const header = text.match(/^(?:"(?:[^"]|"")*"|[^"\n])*/)[0];
  const delimiter = header.replace(/"(?:[^"]|"")*"/g, '').includes('\t') ? '\t' : ',';
  const records = [];
  let row = [], value = '', quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === undefined) throw new Error('A quoted cell is missing its closing quote.');
      if (char !== '"') value += char;
      else if (text[i + 1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (char === delimiter || char === '\n' || char === undefined) {
      // Ignore empty lines, but retain intentionally empty cells in a record.
      if (char === delimiter || row.length || value || closed) row.push(value);
      if (char !== delimiter && row.length) { records.push(row); row = []; }
      value = ''; closed = false;
    } else if (char === '"' && !value && !closed) {
      quoted = true;
    } else {
      if (closed || char === '"') throw new Error('Quote an entire cell and double any quotes inside it.');
      value += char;
    }
  }
  const headers = (records.shift() || []).map(s => s.trim());
  if (!headers.length || headers.includes('') || new Set(headers).size !== headers.length)
    throw new Error('Give every column a unique, non-empty header.');
  if (!records.length) throw new Error('Include at least one data row below the headers.');
  const invalid = records.findIndex(r => r.length !== headers.length);
  if (invalid !== -1) throw new Error(`Row ${invalid + 1} has a different number of cells than the header.`);
  return { headers, rows: records };
}

if (typeof module !== 'undefined') module.exports = { parseRowTable };
