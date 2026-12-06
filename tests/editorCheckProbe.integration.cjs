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
            events[type].push(type === 'beforeinput' ? e.data ?? '\n' : e.key);
            if (type === 'submit') e.preventDefault();
          });
        }
      });
      assert.deepEqual(await run(), { expected, actual: expected, target });
      const keys = [...expected.replace('\n', '')];
      assert.deepEqual(await page.evaluate(() => window.events), {
        keydown: keys, keyup: keys, beforeinput: [...expected], submit: []
      });
    }
    console.log('PASS fixed Unicode sample uses one edit per code point without a submission key');

    const fixture = esbuild.buildSync({
      bundle: true, write: false, format: 'iife', nodePaths: [modules],
      stdin: { resolveDir: process.env.PT_TEST_DEPS, contents: `
        import { EditorView } from 'prosemirror-view';
        import { EditorState } from 'prosemirror-state';
        import { schema } from 'prosemirror-schema-basic';
        window.makeEditor = text => {
          const paragraph = schema.node('paragraph', null, text ? [schema.text(text)] : []);
          const view = new EditorView(document.querySelector('#mount'), {
            state: EditorState.create({ schema, doc: schema.node('doc', null, [paragraph]) }),
            attributes: {id: 'field'},
          });
          view.focus();
          window.editorValue = () => view.state.doc.textBetween(0, view.state.doc.content.size, '\\n', '\\n');
          window.closeEditor = () => view.destroy();
        };
      ` }
    }).outputFiles[0].text;
    await page.addScriptTag({ content: fixture });
    for (const [initial, drop, observed] of [
      ['', 'none', multiline], ['', 'emoji and newline', 'CaféLine B'],
      ['', 'all', ''], ['', 'second line', 'Café🙂\n'], ['existing text', 'none', 'existing text']
    ]) {
      await prepare('<div id="mount"></div>');
      await page.evaluate(({ initial, drop }) => {
        makeEditor(initial);
        let secondLine = false;
        document.querySelector('#field').addEventListener('beforeinput', e => {
          if (drop === 'all' || (drop === 'second line' && secondLine) ||
              (drop === 'emoji and newline' && (e.inputType === 'insertLineBreak' || e.data === '🙂'))) {
            e.preventDefault();
          }
          if (e.inputType === 'insertLineBreak') secondLine = true;
        });
      }, { initial, drop });
      if (initial) await assert.rejects(run(), /empty/i);
      else assert.equal((await run()).actual, observed, drop);
      assert.equal(await page.evaluate(() => editorValue()), observed, drop);
      await page.evaluate(() => closeEditor());
    }
    console.log('PASS ProseMirror document retains accepted edits and existing text');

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
    assert.deepEqual(await page.evaluate(() => released), [...multiline.replace('\n', '')]);
    console.log('PASS canceled and page-handled keys keep their edits and receive keyup');

    await prepare('<input id="field"><textarea id="other"></textarea>');
    await page.evaluate(() => {
      document.querySelector('#field').addEventListener('keydown', () => document.querySelector('#other').focus());
    });
    await assert.rejects(run(), /target|focus|changed/i);
    assert.equal(await page.locator('#field').inputValue(), '');
    assert.equal(await page.locator('#other').inputValue(), '');

    for (const layout of ['inline', 'flex', 'hidden']) {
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
          } else {
            field.style.display = 'flex';
          }
          getSelection().collapse(field, field.childNodes.length);
        });
      }, layout);
      await assert.rejects(run(), error => /visible|unsupported|layout/i.test(error.message) &&
        !error.message.includes('hidden fixture text'));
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
      await assert.rejects(run(), /focus|selection|target|changed/i);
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
    await assert.rejects(run(), /focus|selection|target|changed/i);
    assert.equal(await page.locator('#field').textContent(), '');
    assert.equal(await page.locator('#other').textContent(), 'private sentinel');
    console.log('PASS a redirected selection receives no text');

    await prepare('<textarea id="field"></textarea>');
    const interrupted = await page.evaluate(async () => {
      const field = document.querySelector('#field');
      let current = true;
      field.addEventListener('input', () => { current = false; }, { once: true });
      try { await PTEditorCheck.run(field, { isCurrent: () => current }); }
      catch (error) { return { value: field.value, error: error.message }; }
    });
    assert.equal(interrupted.value, 'C');
    assert.match(interrupted.error, /stopped|changed|interrupted/i);

    await prepare('<textarea id="field"></textarea>');
    await page.evaluate(() => {
      document.querySelector('#field').addEventListener('input', e => {
        e.target.value = 'private'.repeat(500);
      }, { once: true });
    });
    await assert.rejects(run(), err => /large|size|length|unexpected/i.test(err.message) && !err.message.includes('privateprivate'));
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
        try { await PTEditorCheck.run(field, { confirmPage }); }
        catch (error) { return error.message; }
      }, condition);
      assert.match(error ?? 'completed', /stopped|changed|interrupted|empty/i, condition);
      assert.equal(await page.locator('#field').inputValue(), retained);
      assert.equal(await page.locator('#other').inputValue(), '');
    }
    console.log('PASS asynchronous frame checks guard each character and the final readback');

    await prepare('<input id="field">');
    // An unavailable browser command can also return false without dispatching input.
    await page.evaluate(() => { document.execCommand = () => false; });
    await assert.rejects(run(), /browser|command/i);
    assert.equal(await page.locator('#field').inputValue(), '');
    console.log('PASS browser command failure is reported as an incomplete check');
  } finally {
    try { await context?.close(); } finally { fs.rmSync(profile, { recursive: true, force: true }); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
