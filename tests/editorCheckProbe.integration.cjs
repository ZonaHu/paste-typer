// Uses the Playwright, esbuild and ProseMirror packages listed in CONTRIBUTING.md.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const modules = path.join(process.env.PT_TEST_DEPS, 'node_modules');
const { chromium } = require(path.join(modules, 'playwright'));
const esbuild = require(path.join(modules, 'esbuild'));
const script = path.join(__dirname, '../content/editorCheck.js');

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-typer-probe-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true });
    const page = await context.newPage();
    await page.addScriptTag({ path: script });

    async function prepare(markup) {
      await page.evaluate(html => {
        document.body.innerHTML = html;
        document.querySelector('#field')?.focus();
      }, markup);
    }
    const run = () => page.evaluate(() => PTEditorCheck.run(document.querySelector('#field')));
    const multiline = 'Café🙂\nLine B';
    const singleLine = 'Café🙂 Line B';

    function incomplete(result, target, reason, attempted) {
      assert.deepEqual(result, {
        status: 'incomplete', expected: target.endsWith('input') ? singleLine : multiline,
        actual: null, target, reason, attempted
      });
    }

    await prepare('<div id="field" class="ProseMirror" contenteditable="true"><p><br></p></div>');
    await assert.rejects(run(), /empty/i);
    assert.equal(await page.locator('#field').innerHTML(), '<p><br></p>');

    // A page can swallow Enter at keydown and printable keys at legacy textInput.
    await prepare('<textarea id="field"></textarea>');
    await page.evaluate(() => {
      const field = document.querySelector('#field');
      field.addEventListener('keydown', e => {
        if (e.key === 'Enter') e.preventDefault();
      });
      field.addEventListener('textInput', e => {
        if (e.data === '🙂') e.preventDefault();
      });
    });
    assert.equal((await run()).actual, 'CaféLine B');
    assert.equal(await page.locator('#field').inputValue(), 'CaféLine B');
    console.log('PASS native Enter and legacy textInput cancellations reach the probe');

    for (const [markup, target, expected] of [
      ['<textarea id="field"></textarea>', 'Textarea', multiline],
      ['<input id="field">', 'Text input', singleLine],
      ['<input id="field" type="search">', 'Search input', singleLine],
      ['<div id="field" contenteditable="true"></div>', 'Contenteditable', multiline],
      ['<div id="field" contenteditable="plaintext-only"><br></div>', 'Contenteditable', multiline],
      ['<div id="field" contenteditable="true"><p><br></p></div>', 'Contenteditable', multiline],
      ['<input id="field" autocomplete="name">', 'Text input', singleLine],
      ['<textarea id="field" autocomplete="organization"></textarea>', 'Textarea', multiline]
    ]) {
      await prepare('<form>' + markup + '</form>');
      await page.evaluate(() => {
        window.events = { keydown: [], keyup: [], beforeinput: [], submit: [] };
        for (const type of Object.keys(events)) {
          document.querySelector('form').addEventListener(type, e => {
            events[type].push(type === 'beforeinput' ? e.data ?? '\n' :
              (e.key === 'Enter' && e.shiftKey ? 'Shift+Enter' : e.key));
            if (type === 'submit') e.preventDefault();
          });
        }
      });
      assert.deepEqual(await run(), { expected, actual: expected, target });
      const keys = [...expected].map(c => c === '\n' ? (target === 'Textarea' ? 'Enter' : 'Shift+Enter') : c);
      assert.deepEqual(await page.evaluate(() => window.events), {
        keydown: keys, keyup: keys, beforeinput: [...expected], submit: []
      });
    }
    console.log('PASS fixed Unicode sample uses one edit per code point, with Shift+Enter for rich editors');

    const fixture = esbuild.buildSync({
      bundle: true, write: false, format: 'iife', nodePaths: [modules],
      stdin: { resolveDir: process.env.PT_TEST_DEPS, contents: `
        import { EditorView } from 'prosemirror-view';
        import { EditorState } from 'prosemirror-state';
        import { schema } from 'prosemirror-schema-basic';
        import { exampleSetup } from 'prosemirror-example-setup';
        import { keymap } from 'prosemirror-keymap';
        import { splitBlock } from 'prosemirror-commands';
        import { Editor } from '@tiptap/core';
        import StarterKit from '@tiptap/starter-kit';
        window.makeEditor = (text, kind) => {
          const paragraph = schema.node('paragraph', null, text ? [schema.text(text)] : []);
          const mount = document.querySelector('#mount');
          const tiptap = kind === 'Tiptap' && new Editor({ element: mount, extensions: [StarterKit],
            content: '<p></p>', editorProps: { attributes: { id: 'field' } } });
          const view = tiptap ? tiptap.view : new EditorView(mount, {
            state: EditorState.create({ schema, doc: schema.node('doc', null, [paragraph]),
              plugins: kind === 'unbound' ? [] : kind === 'split' ? [keymap({ 'Shift-Enter': splitBlock })] :
                exampleSetup({ schema, menuBar: false }) }),
            attributes: {id: 'field'},
          });
          view.focus();
          window.editorValue = () => view.state.doc.textBetween(0, view.state.doc.content.size, '\\n', '\\n');
          window.closeEditor = () => tiptap ? tiptap.destroy() : view.destroy();
          window.enterKeys = [];
          mount.addEventListener('keydown', e => {
            if (e.key === 'Enter') enterKeys.push(e.shiftKey ? 'Shift+Enter' : 'Enter');
          }, true);
        };
      ` }
    }).outputFiles[0].text;
    await page.addScriptTag({ content: fixture });

    for (const file of ['targetTracker.js', 'inputAdapter.js', 'standardInputAdapter.js']) {
      await page.addScriptTag({ path: path.join(__dirname, '../content', file) });
    }
    await prepare('<input id="neighbor" value="keep"><div id="mount"></div>');
    await page.evaluate(() => makeEditor('', 'ProseMirror'));
    const paragraph = page.locator('#field p');
    await paragraph.click();
    await paragraph.click();
    const started = await page.evaluate(async () => {
      const adapter = new StandardInputAdapter();
      const { element } = await adapter.getTarget();
      await adapter.focus(element);
      return adapter.typeCharacter(element, 'X');
    });
    assert.equal(started.success, true, started.error);
    assert.equal(await page.evaluate(() => editorValue()), 'X');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await paragraph.click();
    await paragraph.click();
    const rechecked = await page.evaluate(() => PTEditorCheck.run(targetTracker.getTarget()));
    assert.equal(rechecked.actual, multiline);
    assert.equal(await page.evaluate(() => editorValue()), multiline);
    assert.equal(await page.locator('#neighbor').inputValue(), 'keep');
    await page.evaluate(() => closeEditor());

    await prepare('<div contenteditable="true" id="outer">outside<section contenteditable="false">' +
      '<input id="inside"><div contenteditable="true" tabindex="0" id="nested"><p>nested</p></div>' +
      '</section></div>');
    for (const [selector, id] of [['#nested p', 'nested'], ['#inside', 'inside']]) {
      await page.locator(selector).click();
      await page.locator(selector).click();
      assert.equal(await page.evaluate(() => targetTracker.getTarget()?.id), id);
    }
    assert.equal(await page.locator('#outer').evaluate(el => el.firstChild.data), 'outside');
    console.log('PASS repeated paragraph clicks select the focused editing host for Start and Check editor, including nested controls');

    for (const [kind, initial, drop, observed] of [
      ['ProseMirror', '', 'none', multiline], ['Tiptap', '', 'none', multiline],
      ['split', '', 'none', multiline],
      ['unbound', '', 'none', 'Café🙂Line B'], ['ProseMirror', '', 'emoji and newline', 'CaféLine B'],
      ['ProseMirror', '', 'all', ''], ['Tiptap', '', 'second line', 'Café🙂\n'],
      ['ProseMirror', 'existing text', 'none', 'existing text']
    ]) {
      await prepare('<div id="mount"></div>');
      await page.evaluate(({ kind, initial, drop }) => {
        makeEditor(initial, kind);
        let secondLine = false;
        document.querySelector('#mount').addEventListener('keydown', e => {
          if (drop === 'all' || drop === 'second line' && secondLine ||
              drop === 'emoji and newline' && ['Enter', '🙂'].includes(e.key)) {
            e.preventDefault();
          }
          if (e.key === 'Enter') secondLine = true;
        }, true);
      }, { kind, initial, drop });
      if (initial) await assert.rejects(run(), /empty/i);
      else {
        assert.deepEqual(await run(), { target: 'ProseMirror', expected: multiline, actual: observed }, kind + ' ' + drop);
        assert.deepEqual(await page.evaluate(() => enterKeys), ['Shift+Enter']);
        if (kind === 'split') assert.equal(await page.locator('#field').innerText(), 'Café🙂\n\nLine B');
      }
      assert.equal(await page.evaluate(() => editorValue()), observed, drop);
      await page.evaluate(() => closeEditor());
    }
    console.log('PASS ProseMirror and Tiptap reports match model hard breaks, canceled and unbound shortcuts');

    // Tiptap can render an empty separator image between breaks while it
    // reconciles a paragraph. Preserve all unmarked breaks in its logical text.
    await prepare('<div id="field" class="ProseMirror" contenteditable="true"><p><br class="ProseMirror-trailingBreak"></p></div>');
    await page.evaluate(() => {
      const field = document.querySelector('#field');
      field.addEventListener('keyup', e => {
        if (e.key !== 'B') return;
        field.innerHTML = '<p>Café🙂Line B<br><img class="ProseMirror-separator" alt=""><br><br class="ProseMirror-trailingBreak"></p>';
        getSelection().collapse(field, field.childNodes.length);
      });
    });
    assert.equal((await run()).actual, 'Café🙂Line B\n\n');

    await prepare('<textarea id="field"></textarea>');
    await page.evaluate(() => {
      const field = document.querySelector('#field');
      field.addEventListener('beforeinput', e => {
        if (e.inputType === 'insertLineBreak' || e.data === '🙂') e.preventDefault();
      });
      field.addEventListener('input', () => {
        if (field.value.endsWith('B')) setTimeout(() => { field.value = field.value.slice(0, -1); }, 250);
      });
    });
    assert.equal((await run()).actual, 'CaféLine ');
    console.log('PASS rejected characters, rejected newline and delayed reconciliation are reported');

    await prepare('<textarea id="field"></textarea>');
    await page.evaluate(() => {
      const field = document.querySelector('#field');
      window.released = [];
      field.addEventListener('keydown', e => {
        if (e.key === 'a') e.preventDefault();
        if (e.key === 'C') queueMicrotask(() => { field.value += 'c'; });
        if (e.key === ' ') field.dispatchEvent(new InputEvent('input', { bubbles: true }));
      });
      field.addEventListener('keypress', e => {
        if (e.key === '🙂') e.preventDefault();
      });
      field.addEventListener('keyup', e => {
        released.push(e.key);
        if (e.key === 'é') field.value += '!';
      });
    });
    assert.equal((await run()).actual, 'cfé!\nLineB');
    assert.deepEqual(await page.evaluate(() => released), [...multiline].map(c => c === '\n' ? 'Enter' : c));
    console.log('PASS canceled and page-handled keys keep their edits and receive keyup');

    await prepare('<input id="field"><textarea id="other"></textarea>');
    await page.evaluate(() => {
      const field = document.querySelector('#field');
      window.readsAfterBlur = 0;
      field.addEventListener('keydown', () => {
        document.querySelector('#other').focus();
        const { get } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        Object.defineProperty(field, 'value', { get() { readsAfterBlur++; return get.call(this); } });
      });
    });
    incomplete(await run(), 'Text input', 'target-changed', 1);
    assert.equal(await page.evaluate(() => readsAfterBlur), 0);
    assert.equal(await page.locator('#field').inputValue(), '');
    assert.equal(await page.locator('#other').inputValue(), '');

    for (const layout of ['paragraphs', 'inline', 'flex', 'hidden']) {
      await prepare('<div id="field" contenteditable="true"></div>');
      await page.evaluate(layout => {
        const field = document.querySelector('#field');
        field.addEventListener('input', e => {
          if (e.data !== 'B') return;
          field.innerHTML = '<p>Café🙂</p><p>Line B</p>';
          if (layout === 'hidden') {
            field.lastElementChild.style.display = 'none';
            field.lastElementChild.textContent = 'hidden fixture text';
          } else if (layout === 'inline') {
            for (const line of field.children) line.style.display = 'inline';
          } else if (layout === 'flex') {
            field.style.display = 'flex';
          }
          getSelection().collapse(field, field.childNodes.length);
        });
      }, layout);
      if (layout === 'paragraphs') {
        assert.equal((await run()).actual, 'Café🙂\n\nLine B');
        assert.equal(await page.locator('#field').innerText(), 'Café🙂\n\nLine B');
      } else {
        incomplete(await run(), 'Contenteditable', 'unsupported-structure', 12);
      }
    }
    console.log('PASS hidden or side-by-side paragraphs cannot generate a multiline report');

    for (const markup of [
      '<input type="password" id="field">',
      '<input autocomplete="section-test one-time-code" id="field">',
      '<label for="field">Card security code</label><input id="field">',
      '<input id="field" aria-label="Password">',
      '<input id="field" readonly>',
      '<fieldset disabled><textarea id="field"></textarea></fieldset>',
      '<input id="field" style="opacity:0">',
      '<input id="field" value=" ">',
      '<div class="monaco-editor"><textarea id="field"></textarea></div>',
      '<div id="field" contenteditable="true"><p>private</p></div>',
      '<div id="field" contenteditable="true"><p><br></p><p><br></p></div>',
      '<div id="field" contenteditable="true"><p contenteditable="false"><br></p></div>',
      '<div id="field" contenteditable="true"><span></span></div>',
      '<div id="field" contenteditable="true"> </div>'
    ]) {
      await prepare(markup);
      const before = await page.locator('#field').evaluate(el => [el.value, el.innerHTML]);
      await assert.rejects(run(), /Error: /, markup);
      assert.deepEqual(await page.locator('#field').evaluate(el => [el.value, el.innerHTML]), before, markup);
    }
    console.log('PASS incompatible, sensitive and nonempty targets are preserved');

    for (const [markup, hostClass, supported] of [
      ['<textarea id="field"></textarea>', '', true],
      ['<div contenteditable="true" id="field"></div>', '', true],
      ['<textarea id="field"></textarea>', 'ql-editor', false],
      ['<textarea aria-labelledby="label" id="field"></textarea><label id="label">Password</label>', '', false]
    ]) {
      await prepare('<input id="other" value="neighbor"><div id="host"></div>');
      const attempt = page.evaluate(async ({ markup, hostClass }) => {
        const host = document.querySelector('#host');
        host.className = hostClass;
        const outer = host.attachShadow({ mode: 'open' });
        outer.innerHTML = '<div id="inner"></div>';
        const root = outer.firstElementChild.attachShadow({ mode: 'open' });
        root.innerHTML = markup;
        const field = root.querySelector('#field');
        field.focus();
        return await PTEditorCheck.run(field);
      }, { markup, hostClass });
      if (supported) assert.equal((await attempt).actual, multiline);
      else {
        await assert.rejects(attempt, /empty|sensitive/i);
        assert.equal(await page.locator('#field').inputValue(), '');
      }
      assert.equal(await page.locator('#other').inputValue(), 'neighbor');
    }
    console.log('PASS nested open shadow targets retain focus, safety checks and neighbor isolation');

    for (const rich of [false, true]) {
      const field = rich ? '<div id="field" contenteditable="true"></div>' : '<textarea id="field"></textarea>';
      await prepare(field + '<div id="other" contenteditable="true">other</div>');
      await page.evaluate(() => {
        document.querySelector('#field').addEventListener('beforeinput', () => {
          const other = document.querySelector('#other');
          const range = document.createRange();
          range.selectNodeContents(other);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
        }, { once: true });
      });
      incomplete(await run(), rich ? 'Contenteditable' : 'Textarea', 'target-changed', 1);
      assert.equal(await page.locator('#other').textContent(), 'other');
      assert.equal(await page.locator('#field').evaluate(el => el.value ?? el.textContent), '');
    }
    await prepare('<div id="field" contenteditable="true"></div><p id="other">private sentinel</p>');
    await page.evaluate(() => {
      document.querySelector('#field').addEventListener('beforeinput', () => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector('#other'));
        range.collapse(true);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      }, { once: true });
    });
    incomplete(await run(), 'Contenteditable', 'target-changed', 1);
    assert.equal(await page.locator('#field').textContent(), '');
    assert.equal(await page.locator('#other').textContent(), 'private sentinel');
    console.log('PASS a redirected selection receives no text');

    await prepare('<textarea id="field"></textarea>');
    const interrupted = await page.evaluate(async () => {
      const field = document.querySelector('#field');
      let current = true;
      field.addEventListener('input', () => { current = false; }, { once: true });
      return { result: await PTEditorCheck.run(field, { isCurrent: () => current }), value: field.value };
    });
    assert.equal(interrupted.value, 'C');
    incomplete(interrupted.result, 'Textarea', 'target-changed', 1);

    await prepare('<textarea id="field"></textarea>');
    await page.evaluate(() => {
      window.oversizedReads = 0;
      document.querySelector('#field').addEventListener('input', e => {
        e.target.value = 'private'.repeat(500);
        const { get } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
        Object.defineProperty(e.target, 'value', { get() { oversizedReads++; return get.call(this); } });
      }, { once: true });
    });
    incomplete(await run(), 'Textarea', 'oversized', 1);
    assert.equal(await page.evaluate(() => oversizedReads), 0);
    console.log('PASS cancellation stops further edits and oversized replacements stay private');

    for (const [condition, retained] of [
      ['parent navigated', 'C'], ['focus moved while confirming', ''],
      ['filled while confirming', 'existing draft'], ['changed during settle', multiline]
    ]) {
      await prepare('<textarea id="field"></textarea><input id="other">');
      const error = await page.evaluate(async condition => {
        const field = document.querySelector('#field');
        const confirmPage = async () => {
          await new Promise(resolve => setTimeout(resolve, 0));
          if (condition === 'focus moved while confirming') document.querySelector('#other').focus();
          if (condition === 'filled while confirming' && !field.value) field.value = 'existing draft';
          if (condition === 'parent navigated' && field.value === 'C') return false;
          return !(condition === 'changed during settle' && field.value.endsWith('B'));
        };
        try { return await PTEditorCheck.run(field, { confirmPage }); }
        catch (error) { return error.message; }
      }, condition);
      if (condition === 'parent navigated' || condition === 'changed during settle') {
        incomplete(error, 'Textarea', 'target-changed', condition === 'parent navigated' ? 1 : 12);
      } else assert.match(error, /stopped|changed|interrupted|empty/i, condition);
      assert.equal(await page.locator('#field').inputValue(), retained);
      assert.equal(await page.locator('#other').inputValue(), '');
    }
    console.log('PASS asynchronous frame checks guard each character and the final readback');

    await prepare('<input id="field">');
    // An unavailable browser command can also return false without dispatching input.
    await page.evaluate(() => { document.execCommand = () => false; });
    incomplete(await run(), 'Text input', 'insert-failed', 1);
    assert.equal(await page.locator('#field').inputValue(), '');
    console.log('PASS browser command failure is reported as an incomplete check');
  } finally {
    try { await context?.close(); } finally { fs.rmSync(profile, { recursive: true, force: true }); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
