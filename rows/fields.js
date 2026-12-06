// Chrome serializes this function into the target tab's isolated world, where the
// normal content scripts supply the same eligibility checks and typing adapter as Start.
async function editMappedRow(request) {
  const page = location.href;
  const clean = text => (text || '').trim().replace(/\s+/g, ' ');
  function labelText(label) {
    if (!label) return '';
    const copy = label.cloneNode(true);
    copy.querySelectorAll('input, textarea, select, [contenteditable]').forEach(node => node.remove());
    return clean(copy.textContent);
  }
  function describe(el) {
    let label = clean(el.getAttribute('aria-label'));
    if (!label) label = clean((el.getAttribute('aria-labelledby') || '').split(/\s+/)
      .map(id => labelText(document.getElementById(id))).join(' '));
    if (!label) label = labelText(el.labels?.[0]);
    // Some portals put the caption beside an unlabelled input in a shared wrapper.
    for (let box = el.parentElement; !label && box && box !== document.body; box = box.parentElement) {
      if (box.querySelectorAll('input,textarea,select,[contenteditable]').length !== 1) break;
      const labels = box.querySelectorAll('label');
      if (labels.length === 1) label = labelText(labels[0]);
    }
    const form = el.form || el.closest('form,[role="form"]');
    const placeholder = el.getAttribute('placeholder') || '';
    const title = label || placeholder || el.name || el.id;
    if (!title) return null;
    const key = JSON.stringify([form?.id || form?.getAttribute('name') || '', el.tagName, el.type || '',
      el.name || '', el.id, label, placeholder]);
    return { key, label: title, el };
  }
  function fields() {
    const result = new Map();
    for (const el of document.querySelectorAll('input,textarea,[contenteditable]')) {
      if (el.type === 'password' || el.parentElement?.isContentEditable || !targetTracker.isEditable(el)) continue;
      const field = describe(el);
      if (field) result.set(field.key, result.has(field.key) ? null : field);
    }
    return result;
  }
  let ownsRun = false;
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  try {
    if (request.page && request.page !== page) throw new Error('Open the original form page before filling this row.');
    if (request.action === 'list') {
      return { page, fields: Array.from(fields().values()).filter(Boolean).map(({key,label}) => ({key,label})) };
    }
    if (request.action === 'stop') {
      if (pasteTyper.rowFillToken === request.token) pasteTyper.rowFillStopped = true;
      return {};
    }
    if (pasteTyper.rowFillToken || pasteTyper.isTyping || pasteTyper.startingSession != null ||
        pasteTyper.clearingSession != null || pasteTyper.pendingInput) throw new Error('Another edit is in progress.');
    pasteTyper.rowFillToken = request.token;
    pasteTyper.rowFillStopped = false;
    ownsRun = true;
    const adapter = new StandardInputAdapter();
    const counts = { direct: 0, typed: 0, unchanged: 0 };
    const entries = request.entries;
    function checkPage() {
      if (location.href !== page || pasteTyper.rowFillStopped) throw new Error('Row stopped. Review the form before retrying.');
    }
    function resolve(entry, available) {
      checkPage();
      const match = available.get(entry.key);
      if (!match) throw new Error(`${entry.column}: field missing, unavailable or ambiguous. Check the mapping.`);
      return match.el;
    }
    const read = el => el.isContentEditable ? el.innerText.replace(/\u00a0/g, ' ') : el.value;
    const available = fields();
    if (!entries.length || new Set(entries.map(entry => entry.key)).size !== entries.length)
      throw new Error('Choose a different field for each mapped column.');
    for (const entry of entries) {
      const el = resolve(entry, available);
      // Number, email and single-line controls can silently sanitize a setter.
      // Test representability off the live form before writing any column.
      if (el.tagName === 'INPUT') {
        const probe = document.createElement('input');
        probe.type = el.type; probe.multiple = el.multiple; probe.value = entry.value;
        if (probe.value !== entry.value) throw new Error(`${entry.column}: this field cannot hold the supplied value.`);
      }
      if (el.maxLength >= 0 && entry.value.length > el.maxLength)
        throw new Error(`${entry.column}: the value does not fit this field.`);
    }
    for (const entry of entries) {
      let el = resolve(entry, fields());
      const value = entry.value;
      if (read(el) === value) { counts.unchanged++; continue; }
      el.focus();
      const original = read(el);
      const checkFocus = () => {
        checkPage();
        if (!targetTracker.isEditable(el) || targetTracker.activeElement() !== el)
          throw new Error(`${entry.column}: the field or focus changed. Review before retrying.`);
      };
      checkFocus();
      if (!el.isContentEditable) {
        const allowed = el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true,
          inputType: 'insertReplacementText', data: value }));
        checkFocus();
        if (allowed && read(el) === original) {
          adapter._setNativeValue(el, value);
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: value }));
        }
        await delay(0); // Let a controlled field reconcile input before committing the edit.
        el = resolve(entry, fields());
        if (read(el) === value) {
          el.dispatchEvent(new Event('change', { bubbles: true }));
          await delay(0);
          el = resolve(entry, fields());
          if (read(el) === value) { counts.direct++; continue; }
        }
      }
      // Retry only an untouched/reverted value. Appending to a partial rewrite can duplicate data.
      if (read(el) !== original)
        throw new Error(`${entry.column}: the page changed the value. Review it before retrying.`);
      checkFocus();
      if (el.isContentEditable) {
        const range = document.createRange(); range.selectNodeContents(el); targetTracker.select(range);
      } else if (original) {
        el.select();
        if (el.selectionStart === null) {
          // Email and number inputs expose no selection offsets to the typing adapter.
          const allowed = el.dispatchEvent(new InputEvent('beforeinput', {
            bubbles: true, cancelable: true, inputType: 'deleteContentBackward'
          }));
          checkFocus();
          if (allowed && read(el) === original) await adapter.clear(el);
          await delay(0);
          if (read(el) !== '') throw new Error(`${entry.column}: the page rejected replacing the current value.`);
        } else if (el.selectionStart !== 0 || el.selectionEnd !== original.length) {
          throw new Error(`${entry.column}: the page changed the selection. Review it before retrying.`);
        }
      }
      if (!value && read(el)) {
        const result = await adapter.simulateBackspace(el);
        if (!result.success) throw new Error(`${entry.column}: ${result.error}`);
      } else {
        for (const character of PTGraphemes.split(value)) {
          checkFocus();
          const result = await adapter.typeCharacter(el, character);
          if (!result.success) throw new Error(`${entry.column}: ${result.error}`);
          await delay(10);
        }
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
      await delay(0);
      if (read(resolve(entry, fields())) !== value) throw new Error(`${entry.column}: the page did not retain the value.`);
      counts.typed++;
    }
    // Catch one field resetting a previous field during a later input/change.
    await delay(32);
    const finalFields = fields();
    for (const entry of entries) {
      if (read(resolve(entry, finalFields)) !== entry.value) throw new Error(`${entry.column}: value changed during this row.`);
    }
    return { counts };
  } catch (error) {
    return { error: error.message };
  } finally {
    if (ownsRun) { pasteTyper.rowFillToken = null; pasteTyper.rowFillStopped = false; }
  }
}
