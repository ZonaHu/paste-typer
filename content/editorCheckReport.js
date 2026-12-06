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

  function originOf(value) {
    if (!value) return '';
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) ? url.origin : '';
    } catch {
      return '';
    }
  }

  function toText(result, context = {}) {
    const { expected, actual, target } = result;
    const origin = originOf(context.origin);
    const lines = ['Paste Typer editor check'];
    if (context.version) lines.push('Extension version ' + context.version);
    if (context.chromiumMajor) lines.push('Chromium ' + context.chromiumMajor);
    if (context.scenario) lines.push('Demo case — ' + context.scenario);
    if (origin) lines.push('Site — ' + origin);
    lines.push('Field type — ' + target, scope(expected), 'Readback 500 ms after the final simulated edit.', '', 'Steps to reproduce');
    if (context.scenario) {
      lines.push('1. Open qa/demo.html in a browser.', '2. Choose “' + context.scenario + '” and click Run check.');
    } else {
      lines.push('1. Open the page' + (origin ? ' on ' + origin : '') + ' and focus an empty field of the type above.',
        '2. Open Paste Typer and click Check editor.');
    }
    const changes = differences(expected, actual);
    lines.push('3. Compare the expected and actual text.');
    if (!context.scenario) lines.push('', 'Page or field description (optional) ____________________');
    lines.push('', 'Expected', JSON.stringify(expected), 'Actual',
      JSON.stringify(actual), '', changes.length ? 'Fail' : 'Pass', ...changes);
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
    const pass = expected === actual;
    const verdict = make('h3', 'pt-check-verdict', pass ? 'Pass · Exact match' : 'Fail · Text differs');
    verdict.dataset.status = pass ? 'pass' : 'fail';
    const sample = make('p', 'pt-check-scope', target + ' · ' + scope(expected) + ' · Read after 500 ms');
    const values = doc.createElement('dl');
    values.className = 'pt-check-values';
    values.append(make('dt', '', 'Expected'), make('dd', 'pt-check-expected', JSON.stringify(expected)),
      make('dt', '', 'Actual'), make('dd', 'pt-check-actual', JSON.stringify(actual)));
    const details = doc.createElement('ul');
    details.className = 'pt-check-differences';
    for (const change of differences(expected, actual)) details.append(make('li', '', change));
    const download = make('button', 'pt-check-download', 'Download report (.txt)');
    download.type = 'button';
    download.addEventListener('click', () => {
      const blob = new Blob([toText(result, context)], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = doc.createElement('a');
      link.href = url;
      link.download = 'paste-typer-editor-check.txt';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    container.replaceChildren(verdict, sample, values);
    if (details.childElementCount) container.append(details);
    container.append(download);
  }

  return { render, toText };
})();
