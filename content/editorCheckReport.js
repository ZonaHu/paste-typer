globalThis.PTEditorCheckReport = (() => {
  function differences(expected, actual) {
    if (expected === actual) return [];
    const source = Array.from(expected);
    const observed = Array.from(actual);
    // Align shared characters so a dropped newline doesn't flag the whole second line.
    const matches = Array.from({ length: source.length + 1 }, () => new Uint32Array(observed.length + 1));
    for (let i = source.length - 1; i >= 0; i--) {
      for (let j = observed.length - 1; j >= 0; j--) {
        matches[i][j] = source[i] === observed[j]
          ? matches[i + 1][j + 1] + 1
          : Math.max(matches[i + 1][j], matches[i][j + 1]);
      }
    }

    const changes = [];
    function describe(kind, side, characters, start, end) {
      if (start === end) return;
      const value = characters.slice(start, end).join('');
      const position = end === start + 1 ? 'character ' + end : 'characters ' + (start + 1) + '–' + end;
      const point = end === start + 1 ? ' (U+' + value.codePointAt(0).toString(16).toUpperCase().padStart(4, '0') + ')' : '';
      changes.push(kind + ' ' + JSON.stringify(value) + ' at ' + side + ' ' + position + point + '.');
    }
    let i = 0, j = 0;
    while (i < source.length || j < observed.length) {
      const startI = i, startJ = j;
      while ((i < source.length || j < observed.length) && source[i] !== observed[j]) {
        if (i < source.length && (j === observed.length || matches[i + 1][j] >= matches[i][j + 1])) i++;
        else j++;
      }
      describe('Missing', 'expected', source, startI, i);
      describe('Unexpected', 'actual', observed, startJ, j);
      if (i < source.length && j < observed.length) { i++; j++; }
    }
    return changes;
  }

  function scope(expected) {
    return expected.includes('\n') ? 'Multiline sample' : 'Single-line sample (space between lines)';
  }

  function webAddress(value) {
    if (!value) return null;
    try {
      const url = new URL(value);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return { origin: url.origin, page: url.origin + url.pathname };
      }
    } catch { /* No shareable address. */ }
    return null;
  }

  function inputPath(target) {
    if (target === 'ProseMirror' || target === 'Contenteditable') return 'Shift+Enter';
    return target === 'Textarea' ? 'Enter' : 'Space';
  }

  function readback(target) {
    if (target === 'ProseMirror') return 'logical paragraphs and hard breaks in the editor DOM';
    if (target === 'Contenteditable') return 'rendered text in the editor';
    return 'field value';
  }

  const reasons = new Map([
    ['target-changed', 'The target, page, focus or selection changed.'],
    ['unsupported-structure', 'The field or its contents became unsupported.'],
    ['oversized', 'The field exceeded the check’s size limit.'],
    ['insert-failed', 'The browser could not insert a sample character.']
  ]);

  function progressOf(result) {
    const sample = Array.from(result.expected);
    const count = Math.max(0, Math.min(Number.isInteger(result.attempted) ? result.attempted : 0, sample.length));
    return {
      progress: 'Attempted ' + count + ' of ' + sample.length + ' code points.',
      prefix: JSON.stringify(sample.slice(0, count).join('')),
      reason: reasons.get(result.reason) || 'The editor check stopped unexpectedly.'
    };
  }

  const noteLimit = 200;
  function reproduction(context) {
    if (context.scenario) return [
      '1. Open qa/demo.html in a browser.',
      '2. Choose “' + context.scenario + '” and click Run check.'
    ];
    const { embedded, includePaths = false } = context;
    const host = webAddress(context.hostUrl || (embedded === false && context.origin));
    const editor = webAddress(context.editorUrl || context.origin) || (embedded === false && host);
    const note = (context.fieldNote || '').replace(/[\x00-\x1f\x7f-\x9f\s]+/g, ' ')
      .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
    const lines = [];
    if (host) lines.push('Host origin — ' + host.origin);
    if (editor) lines.push('Editor origin — ' + editor.origin);
    if (includePaths && host) lines.push('Host page — ' + host.page);
    if (includePaths && embedded && editor) lines.push('Editor frame — ' + editor.page);
    lines.push('Field / setup — ' + (Array.from(note).slice(0, noteLimit).join('') || '____________________'));
    const page = embedded ? 'host page' : embedded === false ? 'top-level page' : 'original test page';
    const location = host ? (includePaths ? ' at ' + host.page : ' on ' + host.origin) : '';
    lines.push('', 'Steps to reproduce', '1. Open the ' + page + location + '.',
      '2. ' + (embedded ? 'Within that page, find the embedded editor and focus' : 'On that page, focus') +
        ' an empty field of the type above. Follow the field / setup note if provided.');
    if (embedded) {
      lines.push('3. Open Paste Typer from the toolbar. If it asks for frame access, allow the current editor site, then refocus the field and reopen Paste Typer.',
        '4. Click Check editor.');
    } else {
      lines.push('3. Open Paste Typer from the toolbar and click Check editor.');
    }
    return lines;
  }

  function toText(result, context = {}) {
    const { expected, actual, target } = result;
    const lines = ['Paste Typer editor check'];
    if (context.version) lines.push('Extension version ' + context.version);
    if (context.chromiumMajor) lines.push('Chromium ' + context.chromiumMajor);
    if (context.scenario) lines.push('Demo case — ' + context.scenario);
    const key = inputPath(target);
    const sequence = expected.replace(key === 'Space' ? ' ' : '\n', '”, ' + key + ', then “');
    lines.push('Field type — ' + target, scope(expected),
      'Input path — Check editor, simulated key events and browser editing commands. Physical keyboard input and Start require separate checks.',
      'Sample sequence — “' + sequence + '”.', '');
    if (context.scenario) lines.push('Steps to reproduce');
    lines.push(...reproduction(context));
    if (result.status === 'incomplete') {
      const { reason, progress, prefix } = progressOf(result);
      lines.push('', 'Incomplete', 'Reason — ' + reason, progress, 'Attempted sample', prefix,
        'Final readback unavailable.');
    } else {
      const changes = differences(expected, actual);
      lines.push('', 'Readback — ' + readback(target) + ', 500 ms after the final simulated edit.',
        '', 'Expected', JSON.stringify(expected), 'Actual', JSON.stringify(actual),
        '', changes.length ? 'Fail' : 'Pass', ...changes);
    }
    return lines.join('\n') + '\n';
  }

  function render(container, result, context = {}) {
    const doc = container.ownerDocument;
    const chromiumMajor = /(?:Chrome|Chromium)\/(\d+)/.exec(doc.defaultView.navigator.userAgent)?.[1];
    context = { ...context, chromiumMajor };
    const make = (tag, className, text) => {
      const node = doc.createElement(tag);
      node.className = className;
      node.textContent = text;
      return node;
    };
    const { expected, actual, target } = result;
    const incomplete = result.status === 'incomplete';
    const status = incomplete ? 'incomplete' : expected === actual ? 'pass' : 'fail';
    const verdict = make('h3', 'pt-check-verdict', {
      pass: 'Pass · Exact match', fail: 'Fail · Text differs', incomplete: 'Incomplete'
    }[status]);
    verdict.dataset.status = status;
    const sample = make('p', 'pt-check-scope', target + ' · ' + scope(expected) + ' · Simulated ' + inputPath(target));
    const values = make('dl', 'pt-check-values', '');
    container.replaceChildren(verdict, sample, values);
    if (incomplete) {
      const { reason, progress, prefix } = progressOf(result);
      values.append(make('dt', '', 'Attempted sample'), make('dd', 'pt-check-progress', progress + ' ' + prefix),
        make('dt', '', 'Stopped because'), make('dd', 'pt-check-reason', reason));
      container.append(make('p', '', 'Final readback unavailable.'));
    } else {
      sample.textContent += ' · Read after 500 ms';
      values.append(make('dt', '', 'Expected'), make('dd', 'pt-check-expected', JSON.stringify(expected)),
        make('dt', '', 'Actual'), make('dd', 'pt-check-actual', JSON.stringify(actual)));
      const details = make('ul', 'pt-check-differences', '');
      for (const change of differences(expected, actual)) details.append(make('li', '', change));
      if (details.childElementCount) container.append(details);
    }

    let includePaths, fieldNote;
    if (!context.scenario) {
      const options = make('details', 'pt-check-options', '');
      options.append(make('summary', '', 'Add details to download'));
      if (webAddress(context.hostUrl) || webAddress(context.editorUrl)) {
        includePaths = make('input', 'pt-check-include-paths', '');
        includePaths.type = 'checkbox';
        const label = make('label', '', '');
        label.append(includePaths, context.embedded ? ' Include host and editor URL paths' : ' Include page URL path');
        options.append(label);
      }
      const label = make('label', '', 'Field or setup steps (optional)');
      fieldNote = make('input', 'pt-check-field-note', '');
      fieldNote.type = 'text';
      fieldNote.maxLength = noteLimit;
      fieldNote.autocomplete = 'off';
      fieldNote.placeholder = 'e.g. Open Feedback, then choose Message';
      label.append(fieldNote);
      options.append(label);
      container.append(options);
    }
    const download = make('button', 'pt-check-download', 'Download report (.txt)');
    download.type = 'button';
    download.addEventListener('click', () => {
      const report = toText(result, { ...context, includePaths: !!includePaths?.checked, fieldNote: fieldNote?.value });
      const blob = new Blob([report], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = doc.createElement('a');
      link.href = url;
      link.download = 'paste-typer-editor-check.txt';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    container.append(download);
  }

  return { render, toText };
})();
