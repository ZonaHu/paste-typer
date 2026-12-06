const byId = id => document.getElementById(id);
const tabId = Number(location.hash.slice(1));
let page, table, mappingKey, mapping = [], current = 0, activeRun;
function status(text, error = false) {
  byId('status').textContent = text;
  byId('status').dataset.error = String(error);
}
async function prepare() {
  const response = await chrome.runtime.sendMessage({ action: 'ptPrepare', tabId });
  if (!response?.success) throw new Error(response?.error || 'Reopen Fill rows from the target tab.');
  const [doc] = await chrome.scripting.executeScript({ target: { tabId }, func: () => location.href });
  if (!doc?.documentId || (page && page !== doc.result)) throw new Error('Return to the original form page and retry.');
  return doc;
}
async function command(doc, request) {
  if (request.action !== 'list') {
    const reply = await chrome.runtime.sendMessage({ action: 'ptRows', tabId,
      documentId: doc.documentId, request: { ...request, page } });
    if (!reply || reply.error) throw new Error(reply?.error || 'The form changed. Retry this row.');
    return reply;
  }
  const [reply] = await chrome.scripting.executeScript({ target: { tabId, documentIds: [doc.documentId] },
    func: editMappedRow, args: [{ ...request, page }] });
  if (!reply?.result || reply.result.error)
    throw new Error(reply?.result?.error || 'The form changed. Check the page and retry this row.');
  return reply.result;
}
async function getFields() {
  const doc = await prepare();
  return (await command(doc, { action: 'list' })).fields;
}
function showMapping(fields) {
  const selects = byId('mapping');
  selects.replaceChildren();
  const labels = new Set(), duplicates = new Set();
  for (const field of fields) {
    if (labels.has(field.label)) duplicates.add(field.label);
    labels.add(field.label);
  }
  table.headers.forEach((header, i) => {
    const label = document.createElement('label');
    label.textContent = header;
    const select = document.createElement('select');
    select.add(new Option('Skip this column', ''));
    for (const field of fields) {
      const [form, , type, name, id, , placeholder] = JSON.parse(field.key);
      const detail = duplicates.has(field.label) ? ' — ' + [form, id || name || placeholder || type].filter(Boolean).join(' / ') : '';
      select.add(new Option(field.label + detail, field.key));
    }
    select.value = mapping[i] || '';
    label.append(select); selects.append(label);
  });
  byId('setup').hidden = false; byId('run').hidden = true;
  status(fields.length ? 'Choose the field for each column you want to fill.' : 'No uniquely identifiable editable fields were found on this page.');
}
function showRow() {
  const count = table.rows.length;
  const done = current >= count;
  byId('setup').hidden = true; byId('run').hidden = false;
  byId('rowNumber').max = count; byId('rowNumber').value = Math.min(current + 1, count);
  byId('rowCount').textContent = 'of ' + count;
  byId('preview').textContent = done ? '' : table.rows[current].filter((_, i) => mapping[i]).slice(0, 2).join(' · ').slice(0, 120);
  byId('fillRow').disabled = done;
  byId('fillRow').textContent = done ? 'End of file' : 'Fill row ' + (current + 1);
}
async function loadFile() {
  const file = byId('file').files[0];
  if (!file) return;
  byId('run').hidden = byId('setup').hidden = byId('forget').hidden = true;
  table = parseRowTable(await file.text());
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([page, [...table.headers].sort()])));
  mappingKey = 'rowMapping:' + Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('');
  const fields = await getFields();
  const saved = (await chrome.storage.local.get(mappingKey))[mappingKey];
  const pairs = new Map(saved || []);
  mapping = table.headers.map(header => pairs.get(header) || '');
  current = 0;
  byId('forget').hidden = !saved;
  if (saved && mapping.some(Boolean) && mapping.every(key => !key || fields.some(field => field.key === key))) {
    showRow(); status('Saved mapping loaded.');
  } else showMapping(fields);
}
async function saveMapping() {
  const selected = Array.from(byId('mapping').querySelectorAll('select'), el => el.value);
  const chosen = selected.filter(Boolean);
  if (!chosen.length || new Set(chosen).size !== chosen.length) throw new Error('Choose at least one field and use each field only once.');
  await chrome.storage.local.set({ [mappingKey]: table.headers.map((header,i) => [header,selected[i]]) });
  mapping = selected; byId('forget').hidden = false; showRow(); status('Mapping saved on this device.');
}
async function fillRow() {
  const doc = await prepare();
  const entries = table.headers.flatMap((column,i) => mapping[i] ? [{column,key:mapping[i],value:table.rows[current][i]}] : []);
  activeRun = { doc, token: crypto.randomUUID() };
  byId('stop').hidden = false; status(`Filling row ${current + 1}…`);
  try {
    const { counts } = await command(doc, { action: 'fill', entries, token: activeRun.token });
    current++;
    showRow();
    status(`Filled row ${current} of ${table.rows.length}. Direct: ${counts.direct}. Typed: ${counts.typed}. Already matched: ${counts.unchanged}.`);
  } finally { activeRun = null; byId('stop').hidden = true; }
}
function handle(id, event, operation) {
  byId(id).addEventListener(event, async () => {
    if (byId('controls').disabled) return;
    byId('controls').disabled = true;
    try { await operation(); } catch (e) { status(e.message, true); }
    finally { byId('controls').disabled = false; }
  });
}
handle('file', 'change', loadFile);
handle('saveMap', 'click', saveMapping);
handle('fillRow', 'click', fillRow);
handle('editMap', 'click', async () => showMapping(await getFields()));
handle('forget', 'click', async () => {
  await chrome.storage.local.remove(mappingKey); mapping = []; byId('forget').hidden = true;
  byId('run').hidden = true; showMapping(await getFields());
});
byId('rowNumber').addEventListener('input', () => {
  const number = byId('rowNumber').valueAsNumber;
  const valid = Number.isInteger(number) && number >= 1 && number <= table.rows.length;
  byId('fillRow').disabled = !valid;
  if (valid) { current = number - 1; showRow(); status(''); }
});
window.addEventListener('pagehide', () => {
  if (activeRun) command(activeRun.doc, {action:'stop', token:activeRun.token}).catch(() => {});
});
byId('stop').addEventListener('click', async () => {
  if (!activeRun) return;
  try { await command(activeRun.doc, {action:'stop',token:activeRun.token}); }
  catch (e) { status(e.message, true); }
});
(async () => {
  const doc = await prepare(); page = doc.result;
  byId('site').textContent = new URL(page).host;
  byId('controls').disabled = false;
})().catch(e => status(e.message, true));
