// Run with PT_TEST_DEPS pointing at a directory containing playwright, esbuild
// and the pinned editors listed in CONTRIBUTING.md. Uses a disposable extension
// copy and Chrome profile, never personal state. Real editors must end with the
// same document a person typing would produce; shadow-DOM and split fields must
// receive the text without redirecting it anywhere else.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const dependencies = process.env.PT_TEST_DEPS;
const modules = path.join(dependencies, 'node_modules');
const { chromium } = require(path.join(modules, 'playwright'));
const esbuild = require(path.join(modules, 'esbuild'));
const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-typer-editors-'));
const extension = path.join(scratch, 'extension');
fs.mkdirSync(extension);
for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
  if (entry.isFile() && /\.(js|html|json|png)$/.test(entry.name)) {
    fs.copyFileSync(path.join(root, entry.name), path.join(extension, entry.name));
  }
}
fs.cpSync(path.join(root, 'content'), path.join(extension, 'content'), { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json')));
manifest.host_permissions = ['http://127.0.0.1/*']; // Disposable fixture only.
fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest));

const bundle = contents => esbuild.buildSync({ bundle: true, write: false, format: 'iife', nodePaths: [modules],
  define: { 'process.env.NODE_ENV': '"production"', global: 'window' },
  stdin: { resolveDir: dependencies, contents } }).outputFiles[0].contents;
const scripts = {
  '/lexical.js': bundle(`
import { createEditor, $getRoot } from 'lexical';
import { registerRichText } from '@lexical/rich-text';
const editor = createEditor({ namespace: 'fixture', onError: error => { window.editorError = String(error); } });
editor.setRootElement(document.getElementById('editor'));
registerRichText(editor);
window.read = () => editor.getEditorState().read(() => $getRoot().getTextContent());
window.ready = true;`),
  // tiptap and plain ProseMirror with their default Markdown-style input
  // rules. On chat pages, plain Enter sends and clears the message.
  '/tiptap.js': bundle(`
import { Editor, Extension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
window.sent = 0;
const Send = Extension.create({ name: 'send', priority: 1000, addKeyboardShortcuts() {
  return { Enter: () => { window.sent++; this.editor.commands.clearContent(); return true; } }; } });
const editor = new Editor({ element: document.getElementById('editor'), extensions: window.chat ? [Send, StarterKit] : [StarterKit] });
window.read = () => editor.getText({ blockSeparator: '\\n' });
window.structure = () => editor.state.doc.toString();
window.ready = true;`),
  '/prosemirror.js': bundle(`
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { Schema } from 'prosemirror-model';
import { schema } from 'prosemirror-schema-basic';
import { addListNodes } from 'prosemirror-schema-list';
import { exampleSetup } from 'prosemirror-example-setup';
import { keymap } from 'prosemirror-keymap';
import { baseKeymap } from 'prosemirror-commands';
const fixture = new Schema({ nodes: addListNodes(schema.spec.nodes, 'paragraph block*', 'block'), marks: schema.spec.marks });
// The chat page binds only Enter (send) and ProseMirror's base keys: no Shift+Enter.
window.sent = 0;
const send = (state, dispatch) => { window.sent++;
  dispatch?.(state.tr.replaceWith(0, state.doc.content.size, fixture.node('paragraph'))); return true; };
const view = new EditorView(document.getElementById('editor'), {
  state: EditorState.create({ schema: fixture, plugins: window.chat
    ? [keymap({ Enter: send }), keymap(baseKeymap)] : exampleSetup({ schema: fixture, menuBar: false }) }) });
window.read = () => view.state.doc.textBetween(0, view.state.doc.content.size, '\\n', '\\n');
window.structure = () => view.state.doc.toString();
window.ready = true;`),
  '/slate.js': bundle(`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { createEditor, Node } from 'slate';
import { Slate, Editable, withReact } from 'slate-react';
import { withHistory } from 'slate-history';
const editor = withHistory(withReact(createEditor()));
const App = () => React.createElement(Slate, { editor, initialValue: [{ type: 'paragraph', children: [{ text: '' }] }] },
  React.createElement(Editable, { id: 'editor', style: { minHeight: '80px', border: '1px solid #999' } }));
createRoot(document.getElementById('app')).render(React.createElement(App));
window.read = () => editor.children.map(block => Node.string(block)).join('\\n');
setTimeout(() => { window.ready = !!document.getElementById('editor'); }, 200);`),
  '/draft.js': bundle(`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Editor, EditorState } from 'draft-js';
let current = EditorState.createEmpty();
const App = () => {
  const [state, setState] = React.useState(current);
  return React.createElement('div', { style: { minHeight: '80px', border: '1px solid #999' } },
    React.createElement(Editor, { editorState: state, onChange: next => { current = next; setState(next); } }));
};
createRoot(document.getElementById('app')).render(React.createElement(App));
window.read = () => current.getCurrentContent().getPlainText('\\n');
setTimeout(() => { window.ready = !!document.querySelector('.public-DraftEditor-content'); }, 200);`),
};

const shell = (head, body) => `<!doctype html><meta charset="utf-8">${head}
<body style="font:16px sans-serif;padding:20px">${body}
<input id="other" value="UNTOUCHED">
<script>window.backspaces = 0;
document.addEventListener('keydown', event => { if (event.key === 'Backspace') backspaces++; }, true);</script>`;
const pages = {
  '/quill': shell('<link rel="stylesheet" href="/deps/quill/dist/quill.snow.css"><script src="/deps/quill/dist/quill.js"></script>',
    `<div id="editor" style="height:160px"></div><script>
      const quill = new Quill('#editor', { theme: 'snow' });
      window.read = () => quill.getText().replace(/\\n$/, ''); window.ready = true;</script>`),
  '/lexical': shell('', '<div id="editor" contenteditable="true" style="min-height:80px;border:1px solid #999"></div><script src="/lexical.js"></script>'),
  '/tiptap': shell('<style>.ProseMirror{min-height:80px;border:1px solid #999}</style>', '<div id="editor"></div><script src="/tiptap.js"></script>'),
  '/tiptap-chat': shell('<style>.ProseMirror{min-height:80px;border:1px solid #999}</style>',
    '<div id="editor"></div><script>window.chat = true;</script><script src="/tiptap.js"></script>'),
  '/prosemirror-chat': shell('<style>.ProseMirror{min-height:80px;border:1px solid #999}</style>',
    '<div id="editor"></div><script>window.chat = true;</script><script src="/prosemirror.js"></script>'),
  '/prosemirror': shell('<link rel="stylesheet" href="/deps/prosemirror-view/style/prosemirror.css"><style>.ProseMirror{min-height:80px;border:1px solid #999}</style>',
    '<div id="editor"></div><script src="/prosemirror.js"></script>'),
  '/slate': shell('', '<div id="app"></div><script src="/slate.js"></script>'),
  '/draft': shell('', '<div id="app"></div><script src="/draft.js"></script>'),
  // Code editors and terminals that take keys through a hidden textarea.
  '/ace': shell('<script src="/deps/ace-builds/src-noconflict/ace.js"></script>',
    `<div id="editor" style="height:160px;width:500px"></div><script>
      const editor = ace.edit('editor'); window.removals = 0;
      editor.session.on('change', change => { if (change.action === 'remove') removals++; });
      window.read = () => editor.getValue(); window.ready = true;</script>`),
  '/codemirror5': shell('<link rel="stylesheet" href="/deps/codemirror/lib/codemirror.css"><script src="/deps/codemirror/lib/codemirror.js"></script>',
    `<div id="editor"></div><script>
      const cm = CodeMirror(document.getElementById('editor'), { lineNumbers: true }); window.removals = 0;
      cm.on('change', (_, change) => { if (change.removed.join('')) removals++; });
      window.read = () => cm.getValue(); window.ready = true;</script>`),
  '/xterm': shell('<link rel="stylesheet" href="/deps/@xterm/xterm/css/xterm.css"><script src="/deps/@xterm/xterm/lib/xterm.js"></script>',
    `<div id="terminal"></div><script>
      const terminal = new Terminal(); terminal.open(document.getElementById('terminal')); let data = '';
      terminal.onData(chunk => { data += chunk; }); window.read = () => data; window.ready = true;</script>`),
  // A list that silently drops digits typed into its items.
  '/numbered': shell('', `<div id="editor" contenteditable="true" style="min-height:40px;border:1px solid #999"><ol><li><br></li></ol></div><script>
      editor.addEventListener('input', () => { const item = editor.querySelector('li');
        if (/\\d/.test(item.textContent)) item.textContent = item.textContent.replace(/\\d/g, ''); });
      window.read = () => editor.innerHTML; window.ready = true;</script>`),
  // An editor that swallows the space key: a person typing gets no space.
  '/swallow': shell('', `<div id="editor" contenteditable="true" style="min-height:40px;border:1px solid #999"></div><script>
      editor.addEventListener('keydown', event => { if (event.key === ' ') event.preventDefault(); });
      window.read = () => editor.textContent; window.ready = true;</script>`),
  // Rich text, code boxes and code editors inside web components.
  '/shadow-rich': shell('', `<rich-field id="open"></rich-field><rich-field id="closed" data-mode="closed"></rich-field><script>
      const editors = {};
      customElements.define('rich-field', class extends HTMLElement {
        connectedCallback() { if (editors[this.id]) return;
          const root = this.attachShadow({ mode: this.dataset.mode || 'open' });
          root.innerHTML = '<div contenteditable="true" style="min-height:40px;width:300px;border:1px solid #999"></div>';
          editors[this.id] = root.firstElementChild; }
      });
      window.read = id => editors[id].textContent; window.ready = true;</script>`),
  '/shadow-otp': shell('', `<otp-field id="otp"></otp-field><script>
      let boxes = [];
      customElements.define('otp-field', class extends HTMLElement {
        connectedCallback() { if (this.shadowRoot) return;
          this.attachShadow({ mode: 'open' }).innerHTML = Array.from({ length: 6 }, () => '<input maxlength="1" size="1">').join('');
          boxes = Array.from(this.shadowRoot.querySelectorAll('input')); }
      });
      window.read = () => boxes.map(box => box.value).join(''); window.ready = true;</script>`),
  '/shadow-code': shell('<script src="/deps/codemirror/lib/codemirror.js"></script><script src="/deps/ace-builds/src-noconflict/ace.js"></script>',
    `<code-host id="cm"></code-host><code-host id="ace"></code-host><code-host id="closedcm" data-mode="closed"></code-host><script>
      const editors = {};
      customElements.define('code-host', class extends HTMLElement {
        connectedCallback() { if (editors[this.id]) return;
          const root = this.attachShadow({ mode: this.dataset.mode || 'open' });
          root.innerHTML = '<link rel="stylesheet" href="/deps/codemirror/lib/codemirror.css"><div style="height:120px;width:400px;border:1px solid #999"></div>';
          const div = root.lastElementChild;
          if (this.id === 'ace') { const editor = ace.edit(div); editor.renderer.attachToShadowRoot(); editors[this.id] = () => editor.getValue(); }
          else { const cm = CodeMirror(div); editors[this.id] = () => cm.getValue(); } }
      });
      window.read = id => editors[id](); window.ready = true;</script>`),
  // A long document: each typed character must not re-read all of it many times.
  '/long': shell('', `<div id="editor" contenteditable="true" style="border:1px solid #999"></div><script>
      editor.innerHTML = '<p>Paragraph text that fills the document.</p>'.repeat(1500) + '<p id="last"><br></p>';
      window.read = () => document.getElementById('last').textContent; window.ready = true;</script>`),
  // Plain editable boxes: one collapses newlines like HTML, one preserves them.
  '/plain': shell('', `<div id="editor" contenteditable="true" style="min-height:40px;border:1px solid #999"></div>
    <div id="pre" contenteditable="true" style="white-space:pre-wrap;min-height:40px;border:1px solid #999"></div><script>
      window.read = id => document.getElementById(id).innerText; window.ready = true;</script>`),
  '/form': shell('', `<input id="field"><script>window.read = () => field.value; window.ready = true;</script>`),
  '/closed': shell('', `<closed-field id="closed"></closed-field><script>
      let inner;
      customElements.define('closed-field', class extends HTMLElement {
        constructor() { super(); const root = this.attachShadow({ mode: 'closed' });
          root.innerHTML = '<input id="inner">'; inner = root.getElementById('inner'); }
      });
      window.read = () => inner.value; window.ready = true;</script>`),
  '/ckeditor': shell('<script src="/deps/@ckeditor/ckeditor5-build-classic/build/ckeditor.js"></script>',
    `<div id="editor"></div><script>
      ClassicEditor.create(document.getElementById('editor')).then(editor => {
        window.read = () => editor.getData(); window.ready = true; });</script>`),
  '/shoelace': shell(`<link rel="stylesheet" href="/deps/@shoelace-style/shoelace/cdn/themes/light.css">
    <script type="module" src="/deps/@shoelace-style/shoelace/cdn/shoelace-autoloader.js"></script>`,
    `<sl-input id="name" label="Name"></sl-input><script>
      customElements.whenDefined('sl-input').then(() => document.getElementById('name').updateComplete).then(() => {
        window.read = () => document.getElementById('name').value; window.ready = true; });</script>`),
  '/shadow': shell('', `<plain-field id="plain"></plain-field><outer-field id="outer"></outer-field><script>
      customElements.define('plain-field', class extends HTMLElement {
        constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<label>Name <input id="inner"></label>'; }
      });
      customElements.define('outer-field', class extends HTMLElement {
        constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<div><plain-field id="nested"></plain-field></div>'; }
      });
      window.read = id => id === 'outer'
        ? outer.shadowRoot.getElementById('nested').shadowRoot.getElementById('inner').value
        : plain.shadowRoot.getElementById('inner').value;
      window.ready = true;</script>`),
  '/split': shell('', `
    <div id="phone"><input id="p1" maxlength="3" size="3"> - <input id="p2" maxlength="3" size="3"> - <input id="p4" maxlength="4" size="4"></div>
    <div id="dob"><input id="m" maxlength="2" size="2"><span>/</span><input id="d" maxlength="2" size="2"><span>/</span><input id="y" maxlength="4" size="4"></div>
    <section><input id="zip" maxlength="5" size="5"></section><section><input id="card" maxlength="4" size="4"></section>
    <div id="skip"><input id="s1" maxlength="2" size="2"><input id="s2" maxlength="2" size="2"><input id="s3" maxlength="2" size="2"></div>
    <div id="checkout"><input id="cardnum" maxlength="19" size="19"><input id="exp" maxlength="5" size="5"></div>
    <script>
      // Advance as soon as a box is full, on input (phone) or keyup (date).
      const advance = (fields, type, target = index => fields[index + 1]) => fields.forEach((field, index) =>
        field.addEventListener(type, () => { if (field.value.length >= field.maxLength) target(index)?.focus(); }));
      advance([p1, p2, p4], 'input'); advance([m, d, y], 'keyup');
      advance([zip], 'input', () => card); advance([s1, s2, s3], 'input', () => s3); advance([cardnum], 'input', () => exp);
      window.read = ids => ids.split(',').map(id => document.getElementById(id).value).join('|'); window.ready = true;</script>`),
};
const types = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (scripts[url]) { res.setHeader('Content-Type', 'text/javascript'); res.end(scripts[url]); return; }
  if (url.startsWith('/deps/')) {
    const file = path.join(modules, path.normalize(url.slice('/deps/'.length)));
    if (!file.startsWith(modules + path.sep) || !fs.existsSync(file)) { res.statusCode = 404; res.end(); return; }
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res); return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(pages[url] || 'not found');
});

(async () => {
  let context, page, worker;
  const failures = [];
  // A fresh browser per check: on a managed Chrome, cloud policy can disable
  // an unpacked extension a few seconds after it loads.
  const check = async (name, run) => {
    if (process.env.PT_ONLY && !new RegExp(process.env.PT_ONLY, 'i').test(name)) return;
    try {
      context = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(scratch, 'profile-')), {
        headless: true, channel: 'chrome', ignoreDefaultArgs: ['--disable-extensions'],
        args: ['--enable-unsafe-extension-debugging']
      });
      const cdp = await context.browser().newBrowserCDPSession();
      await cdp.send('Extensions.loadUnpacked', { path: extension });
      worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
      page = await context.newPage();
      await run();
      console.log('PASS ' + name);
    } catch (error) { failures.push(name); console.error('FAIL ' + name + ': ' + error.message); }
    finally { await context?.close().catch(() => {}); }
  };
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const tabId = () => worker.evaluate(async () => (await chrome.tabs.query({})).find(t => t.url?.startsWith('http://127.0.0.1:')).id);
    const route = async message => worker.evaluate(async ({ tabId, message }) => {
      await frameRouter.prepare(tabId);
      return frameRouter.route(tabId, message, 0);
    }, { tabId: await tabId(), message });
    const type = async (pagePath, selector, text, typoChance = 0, before = async () => {}) => {
      await page.goto(url + pagePath);
      await page.waitForFunction(() => window.ready === true, null, { timeout: 20000 });
      await page.click(selector);
      await page.waitForTimeout(100);
      // Deterministic engine in the content script's own world: no random
      // pauses, and every eligible character gets its first neighbouring typo.
      await route({ action: 'getTypingProgress' });
      await worker.evaluate(async tabId => chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] }, world: 'ISOLATED',
        func: () => {
          pasteTyper.pauseChance = 0; Math.random = () => 0;
          // Count full reads of a rich field's text.
          globalThis.ptRichReads = 0;
          const read = StandardInputAdapter.prototype._richText;
          StandardInputAdapter.prototype._richText = function (...args) { globalThis.ptRichReads++; return read.apply(this, args); };
        }
      }), await tabId());
      await before();
      let response;
      try { response = await route({ action: 'startTyping', text, speed: 1, typoChance, targetElement: true }); }
      catch (error) { response = { success: false, error: error.message }; }
      if (response?.success === false) return { error: response.error, position: 0 };
      for (let count = 0; count < 500; count++) {
        const state = await route({ action: 'getTypingProgress' });
        if (!state.isTyping) { await page.waitForTimeout(50); return state; }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error('Typing timed out');
    };
    const read = arg => page.evaluate(arg => window.read(arg), arg);
    const richReads = async () => (await worker.evaluate(async tabId => chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] }, world: 'ISOLATED', func: () => globalThis.ptRichReads }), await tabId()))[0].result;
    const untouched = async () => assert.equal(await page.locator('#other').inputValue(), 'UNTOUCHED');
    const typed = result => assert.equal(result.error, null, `stopped at ${result.position}: ${result.error}`);

    const codeEditors = [
      { name: 'Ace', path: '/ace', click: '#editor' },
      { name: 'CodeMirror 5', path: '/codemirror5', click: '.CodeMirror' }
    ];
    for (const editor of [...codeEditors, { name: 'xterm', path: '/xterm', click: '.xterm' }]) {
      for (const control of ['date', 'select']) await check(`regression: ${editor.name} never receives text selected for ${control}`, async () => {
        const result = await type(editor.path, editor.click, 'echo hi\n', 0, async () => {
          await page.evaluate(control => {
            const field = document.createElement(control === 'select' ? 'select' : 'input');
            if (control === 'date') field.type = 'date';
            field.id = 'selected-control'; document.body.append(field); field.focus();
          }, control);
        });
        assert.ok(result.error, 'unsupported controls must reject Start');
        assert.equal(result.position, 0); assert.equal(await read(), '');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'selected-control'); await untouched();
      });
      for (const control of ['date', 'select']) await check(`regression: floating Start remembers a rejected ${control} after ${editor.name}`, async () => {
        const result = await type(editor.path, editor.click, 'echo hi\n', 0, async () => {
          await route({ action: 'toggleFloatingUI' });
          await page.evaluate(control => {
            const field = document.createElement(control === 'select' ? 'select' : 'input');
            if (control === 'date') field.type = 'date';
            document.body.append(field); field.focus();
          }, control);
          await page.locator('#paste-typer-floating-ui #textInput').click();
        });
        assert.ok(result.error); assert.equal(result.position, 0); assert.equal(await read(), ''); await untouched();
      });
      await check(`regression: ${editor.name} still starts from its floating panel`, async () => {
        const result = await type(editor.path, editor.click, 'hello', 0, async () => {
          await route({ action: 'toggleFloatingUI' });
          await page.locator('#paste-typer-floating-ui #textInput').click();
        });
        typed(result); assert.equal(await read(), 'hello'); await untouched();
      });
    }
    for (const editor of codeEditors) {
      await check(`regression: floating Clear remembers a rejected control after ${editor.name}`, async () => {
        const result = await type(editor.path, editor.click, 'X', 0, async () => {
          await page.evaluate(name => {
            const editor = name === 'Ace' ? document.getElementById('editor').env.editor
              : document.querySelector('.CodeMirror').CodeMirror;
            editor.setValue('previous');
          }, editor.name);
          await route({ action: 'toggleFloatingUI' });
          await page.evaluate(() => {
            const field = document.createElement('input'); field.type = 'date'; document.body.append(field); field.focus();
          });
          await page.locator('#paste-typer-floating-ui #textInput').click();
          const cleared = await route({ action: 'resetTyping' });
          assert.equal(cleared.success, false); assert.equal(await read(), 'previous');
        });
        assert.ok(result.error); assert.equal(await read(), 'previous'); await untouched();
      });
      for (const stage of ['focus', 'change']) await check(`regression: ${editor.name} stops after ${stage} redirects focus`, async () => {
        const result = await type(editor.path, editor.click, 'ABC', 0, async () => {
          await page.evaluate(({ name, stage }) => {
            const editor = name === 'Ace' ? document.getElementById('editor').env.editor
              : document.querySelector('.CodeMirror').CodeMirror;
            if (stage === 'focus') {
              document.activeElement.blur();
              editor.on('focus', () => document.getElementById('other').focus());
            } else editor.on('change', () => document.getElementById('other').focus());
          }, { name: editor.name, stage });
        });
        assert.ok(result.error, 'code input must stop when the editor loses focus');
        assert.equal(result.position, 0);
        assert.equal(await read(), stage === 'change' ? 'A' : ''); await untouched();
      });
      await check(`regression: ${editor.name} Clear works from the floating panel`, async () => {
        const result = await type(editor.path, editor.click, 'X', 0, async () => {
          await page.evaluate(name => {
            const editor = name === 'Ace' ? document.getElementById('editor').env.editor
              : document.querySelector('.CodeMirror').CodeMirror;
            editor.setValue('previous');
          }, editor.name);
          await route({ action: 'toggleFloatingUI' });
          await page.locator('#paste-typer-floating-ui #textInput').click();
          const cleared = await route({ action: 'resetTyping' });
          assert.notEqual(cleared?.success, false, cleared?.error); assert.equal(await read(), '');
        });
        typed(result); assert.equal(await read(), 'X'); await untouched();
      });
    }
    await check('regression: manual focus never continues into an adjacent short field', async () => {
      let clicked;
      const result = await type('/split', '#s1', '1122', 0, async () => {
        await page.evaluate(() => {
          for (const id of ['s1', 's2']) { const old = document.getElementById(id); old.replaceWith(old.cloneNode()); }
          s1.focus(); s1.addEventListener('input', () => { if (s1.value.length === 2) window.firstFull = true; });
        });
        await worker.evaluate(async tabId => chrome.scripting.executeScript({
          target: { tabId, frameIds: [0] }, world: 'ISOLATED', func: () => { pasteTyper.getRandomDelay = () => 400; }
        }), await tabId());
        clicked = page.waitForFunction(() => window.firstFull === true).then(() => page.locator('#s2').click());
      });
      await clicked;
      assert.ok(result.error); assert.equal(result.position, 2);
      assert.equal(await read('s1,s2,s3'), '11||'); await untouched();
    });
    for (const separator of ['heading', 'link', 'text']) await check(`regression: split fields cannot cross a ${separator}`, async () => {
      const result = await type('/split', '#s1', '1122', 0, async () => {
        await page.evaluate(separator => {
          const old = document.getElementById('s1'); old.replaceWith(old.cloneNode());
          const label = separator === 'text' ? document.createTextNode('Another field')
            : Object.assign(document.createElement(separator === 'link' ? 'a' : 'h2'), { textContent: 'Another field' });
          s2.before(label); s1.focus();
          s1.addEventListener('input', () => { if (s1.value.length === 2) s2.focus(); });
        }, separator);
      });
      assert.ok(result.error); assert.equal(await read('s1,s2,s3'), '11||'); await untouched();
    });
    await check('regression: split fields accept page-owned beforeinput with immediate auto-advance', async () => {
      const result = await type('/split', '#s1', '1122', 0, async () => {
        await page.evaluate(() => {
          for (const id of ['s1', 's2']) { const old = document.getElementById(id); old.replaceWith(old.cloneNode()); }
          s1.focus();
          for (const field of [s1, s2]) field.addEventListener('beforeinput', event => {
            event.preventDefault();
            const start = field.selectionStart, end = field.selectionEnd;
            field.value = field.value.slice(0, start) + event.data + field.value.slice(end);
            field.setSelectionRange(start + event.data.length, start + event.data.length);
            field.dispatchEvent(new InputEvent('input', { data: event.data, bubbles: true }));
            if (field.value.length === field.maxLength) field.nextElementSibling.focus();
          });
        });
      });
      typed(result); assert.equal(await read('s1,s2,s3'), '11|22|'); await untouched();
    });
    await check('regression: a rejected top-frame control supersedes an iframe terminal', async () => {
      await page.goto(url + '/form');
      await page.evaluate(() => {
        const frame = document.createElement('iframe'); frame.src = '/xterm'; frame.style = 'width:700px;height:400px';
        const field = document.createElement('input'); field.type = 'date'; field.id = 'date';
        document.body.append(frame, field);
      });
      await page.frameLocator('iframe').locator('.xterm').click();
      const selectedRoute = message => worker.evaluate(async message => {
        const tab = (await chrome.tabs.query({})).find(tab => tab.url?.startsWith('http://127.0.0.1:'));
        return frameRouter.route(tab.id, message);
      }, message);
      await selectedRoute({ action: 'getTypingProgress' });
      await page.locator('#date').click();
      // A blurred iframe may redraw its selection after the user chose a
      // top-frame control. That must not make the old terminal latest again.
      await page.frameLocator('iframe').locator('body').evaluate(() => document.dispatchEvent(new Event('selectionchange')));
      const started = await selectedRoute({ action: 'startTyping', text: 'echo hi\n', speed: 1, typoChance: 0, targetElement: true });
      assert.equal(started.success, false);
      assert.equal(await page.frameLocator('iframe').locator('body').evaluate(() => window.read()), ''); await untouched();
    });
    for (const fixture of [
      { name: 'space', text: 'hello world', drop: ' ', position: 5, actual: 'hello' },
      { name: 'newline', text: 'one\ntwo', drop: '\n', position: 3, actual: 'one' },
      { name: 'punctuation', text: 'A!B', drop: '!', position: 1, actual: 'A' },
      { name: 'emoji', text: 'A😀B', drop: '😀', position: 1, actual: 'A' }
    ]) await check(`regression: rich text rejects a missing ${fixture.name}`, async () => {
      const result = await type('/plain', '#editor', fixture.text, 0, async () => {
        await page.evaluate(drop => editor.addEventListener('input', event => {
          if (event.data !== drop) return;
          editor.textContent = editor.innerText.split(drop).join('');
          const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false);
          getSelection().removeAllRanges(); getSelection().addRange(range);
        }), fixture.drop);
      });
      assert.ok(result.error); assert.equal(result.position, fixture.position);
      assert.equal(await read('editor'), fixture.actual); await untouched();
    });
    await check('regression: rich text preserves punctuation before the edited range', async () => {
      const result = await type('/plain', '#editor', 'X', 0, async () => {
        await page.evaluate(() => {
          editor.textContent = 'old! ';
          const caret = () => { const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false);
            getSelection().removeAllRanges(); getSelection().addRange(range); };
          caret(); editor.addEventListener('input', () => { editor.textContent = editor.textContent.replace('!', ''); caret(); });
        });
      });
      assert.ok(result.error); assert.equal(result.position, 0); assert.equal(await read('editor'), 'old X'); await untouched();
    });
    for (const fixture of [
      { name: 'superscript', before: '5m²', after: '5m2' },
      { name: 'circled digit', before: 'old ①', after: 'old 1' },
      { name: 'curly quotes', before: '“old”', after: '"old"' },
      { name: 'em dash', before: 'old—', after: 'old--' },
      { name: 'enclosed emoji', before: 'old ㊗️', after: 'old 祝️' }
    ]) await check(`regression: rich text rejects changing an earlier ${fixture.name}`, async () => {
      const result = await type('/plain', '#editor', 'X', 0, async () => {
        await page.evaluate(fixture => {
          editor.textContent = fixture.before;
          const caret = () => { const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false);
            getSelection().removeAllRanges(); getSelection().addRange(range); };
          caret(); editor.addEventListener('input', () => { editor.textContent = fixture.after + 'X'; caret(); });
        }, fixture);
      });
      assert.ok(result.error); assert.equal(result.position, 0);
      assert.equal(await read('editor'), fixture.after + 'X'); await untouched();
    });
    await check('regression: ProseMirror smart typography matches a real keyboard at the caret', async () => {
      const source = '"quote" -- ...';
      await page.goto(url + '/prosemirror');
      await page.waitForFunction(() => window.ready === true);
      await page.locator('.ProseMirror').click(); await page.keyboard.type(source);
      const expected = await read();
      const result = await type('/prosemirror', '.ProseMirror', source);
      typed(result); assert.equal(await read(), expected); await untouched();
    });
    await check('regression: Slate preserves consecutive and trailing newlines', async () => {
      const result = await type('/slate', '#editor', 'a\n\nb\n');
      typed(result); assert.equal(await read(), 'a\n\nb\n'); await untouched();
    });

    const editors = [
      { name: 'Quill 2', path: '/quill', click: '.ql-editor', document: lines => lines.join('\n') },
      { name: 'Lexical 0.21', path: '/lexical', click: '#editor', document: lines => lines.join('\n') },
      { name: 'CKEditor 5', path: '/ckeditor', click: '.ck-editor__editable', document: lines => lines.map(line => `<p>${line}</p>`).join('') },
      { name: 'tiptap 3', path: '/tiptap', click: '.ProseMirror', document: lines => lines.join('\n') },
      { name: 'ProseMirror', path: '/prosemirror', click: '.ProseMirror', document: lines => lines.join('\n') },
      { name: 'Slate', path: '/slate', click: '#editor', document: lines => lines.join('\n') },
      { name: 'Draft.js', path: '/draft', click: '.public-DraftEditor-content', document: lines => lines.join('\n') },
    ];
    for (const editor of editors) {
      await check(`${editor.name} types a sentence`, async () => {
        const result = await type(editor.path, editor.click, 'Hello, world! 123');
        typed(result); assert.equal(await read(), editor.document(['Hello, world! 123'])); await untouched();
      });
      await check(`${editor.name} types several lines`, async () => {
        const result = await type(editor.path, editor.click, 'First line\nSecond line\nThird');
        typed(result); assert.equal(await read(), editor.document(['First line', 'Second line', 'Third'])); await untouched();
      });
      await check(`${editor.name} corrects simulated typos`, async () => {
        const result = await type(editor.path, editor.click, 'quick fox', 1);
        typed(result); assert.equal(await read(), editor.document(['quick fox']));
        assert.ok(await page.evaluate(() => window.backspaces) > 0, 'expected at least one simulated typo');
      });
    }

    // Markdown-style shortcuts turn typed markers into structure, as they do
    // for a person. Each newline is Shift+Enter, a line break in the same
    // paragraph. The results match Playwright's trusted keyboard.
    await check('tiptap turns "- " into a list like a person typing', async () => {
      const result = await type('/tiptap', '.ProseMirror', '- apple\n- banana');
      typed(result); assert.equal(await page.evaluate(() => window.structure()),
        'doc(bulletList(listItem(paragraph("apple", hardBreak, "- banana"))), paragraph)'); await untouched();
    });
    await check('ProseMirror turns "- " into a list like a person typing', async () => {
      const result = await type('/prosemirror', '.ProseMirror', '- apple\n- banana');
      typed(result); assert.equal(await page.evaluate(() => window.structure()),
        'doc(bullet_list(list_item(paragraph("apple", hard_break, "- banana"))))'); await untouched();
    });
    await check('ProseMirror turns "1. " into a numbered list like a person typing', async () => {
      const result = await type('/prosemirror', '.ProseMirror', '1. one\n2. two');
      typed(result); assert.equal(await page.evaluate(() => window.structure()),
        'doc(ordered_list(list_item(paragraph("one", hard_break, "2. two"))))'); await untouched();
    });
    // Many chat boxes are ProseMirror editors that send on plain Enter.
    await check('a ProseMirror chat box gets line breaks and never sends', async () => {
      const result = await type('/tiptap-chat', '.ProseMirror', 'line one\nline two\nline three');
      typed(result); assert.equal(await page.evaluate(() => window.sent), 0);
      assert.equal(await page.evaluate(() => window.structure()),
        'doc(paragraph("line one", hardBreak, "line two", hardBreak, "line three"))'); await untouched();
    });
    await check('a ProseMirror box without Shift+Enter stops before the newline', async () => {
      const result = await type('/prosemirror-chat', '.ProseMirror', 'first\nsecond');
      assert.match(result.error || '', /Shift\+Enter/); assert.equal(result.position, 5);
      assert.equal(await page.evaluate(() => window.sent), 0); assert.equal(await read(), 'first'); await untouched();
    });
    await check('a digit dropped inside an existing numbered list still stops typing', async () => {
      const result = await type('/numbered', '#editor li', '1 apple');
      assert.match(result.error || '', /changed|rejected/i); assert.equal(result.position, 0); await untouched();
    });
    await check('a rich editor that swallows the space key stops typing instead of merging words', async () => {
      const result = await type('/swallow', '#editor', 'hello world');
      assert.match(result.error || '', /changed|rejected/i); assert.equal(result.position, 5);
      assert.equal(await read(), 'hello'); await untouched();
    });
    await check('a long rich document is read a few times per typed character, not dozens', async () => {
      const result = await type('/long', '#last', 'abc');
      typed(result); assert.equal(await read(), 'abc');
      const reads = await richReads();
      assert.ok(reads <= 12, `read the whole document ${reads} times for 3 characters`); await untouched();
    });
    await check('ProseMirror quote and smart-quote rules apply like a person typing', async () => {
      const result = await type('/prosemirror', '.ProseMirror', '> quoted "text"');
      typed(result); assert.equal(await page.evaluate(() => window.structure()),
        'doc(blockquote(paragraph("quoted “text”")))'); await untouched();
    });

    // Code is typed literally: no auto-indent or paired characters.
    const code = 'if (a) {\n  b("x");\n}';
    for (const editor of [{ name: 'Ace', path: '/ace', click: '#editor' },
      { name: 'CodeMirror 5', path: '/codemirror5', click: '.CodeMirror' }]) {
      await check(`${editor.name} types code literally`, async () => {
        const result = await type(editor.path, editor.click, code);
        typed(result); assert.equal(await read(), code); await untouched();
      });
      await check(`${editor.name} corrects simulated typos`, async () => {
        const result = await type(editor.path, editor.click, 'quick fox', 1);
        typed(result); assert.equal(await read(), 'quick fox');
        assert.ok(await page.evaluate(() => window.removals) > 0, 'expected at least one simulated typo');
      });
    }

    await check('xterm.js receives keys, with Enter for each newline', async () => {
      const result = await type('/xterm', '.xterm', 'echo Hi 1;\nls -la');
      typed(result); assert.equal(await read(), 'echo Hi 1;\rls -la');
      assert.equal(result.deliveryVerified, false, 'a terminal cannot confirm what the remote side received');
      await untouched();
    });
    await check('xterm.js never gets simulated typos, even at the maximum rate', async () => {
      // Each key runs as it arrives; a wrong key could be a command.
      const result = await type('/xterm', '.xterm', 'quick fox', 1);
      typed(result); assert.equal(await read(), 'quick fox');
    });

    await check('input inside a closed shadow root receives the text', async () => {
      const result = await type('/closed', '#closed', 'hello world');
      typed(result); assert.equal(await read(), 'hello world'); await untouched();
    });

    await check('input inside an open shadow root receives the text', async () => {
      const result = await type('/shadow', '#plain input', 'hello world');
      typed(result); assert.equal(await read('plain'), 'hello world'); assert.equal(await read('outer'), ''); await untouched();
    });
    await check('input inside nested shadow roots receives the text', async () => {
      const result = await type('/shadow', '#outer input', 'nested 42');
      typed(result); assert.equal(await read('outer'), 'nested 42'); assert.equal(await read('plain'), ''); await untouched();
    });
    await check('rich text inside an open shadow root receives the text', async () => {
      const result = await type('/shadow-rich', '#open', 'hello world');
      typed(result); assert.equal(await read('open'), 'hello world'); assert.equal(await read('closed'), ''); await untouched();
    });
    await check('rich text inside a closed shadow root receives the text', async () => {
      const result = await type('/shadow-rich', '#closed', 'hello world');
      typed(result); assert.equal(await read('closed'), 'hello world'); assert.equal(await read('open'), ''); await untouched();
    });
    await check('code boxes inside a shadow root receive every digit', async () => {
      const result = await type('/shadow-otp', '#otp input', '123456');
      typed(result); assert.equal(await read(), '123456'); await untouched();
    });
    await check('CodeMirror 5 inside an open shadow root types code literally', async () => {
      const result = await type('/shadow-code', '#cm', 'if (a) {\n  b();\n}');
      typed(result); assert.equal(await read('cm'), 'if (a) {\n  b();\n}'); assert.equal(await read('ace'), ''); await untouched();
    });
    await check('Ace inside an open shadow root types code literally', async () => {
      const result = await type('/shadow-code', '#ace', 'if (a) {\n  b();\n}');
      typed(result); assert.equal(await read('ace'), 'if (a) {\n  b();\n}'); assert.equal(await read('cm'), ''); await untouched();
    });
    await check('a code editor inside a closed shadow root explains why it cannot be typed into', async () => {
      const result = await type('/shadow-code', '#closedcm', 'abc');
      assert.match(result.error || '', /closed/i); assert.equal(await read('closedcm'), ''); await untouched();
    });
    await check('Shoelace sl-input receives the text', async () => {
      const result = await type('/shoelace', '#name', 'Ada Lovelace');
      typed(result); assert.equal(await read(), 'Ada Lovelace'); await untouched();
    });

    await check('phone boxes that advance on input receive every digit', async () => {
      const result = await type('/split', '#p1', '5551234567');
      typed(result); assert.equal(await read('p1,p2,p4'), '555|123|4567'); await untouched();
    });
    await check('date boxes that advance on keyup receive every digit', async () => {
      const result = await type('/split', '#m', '12251990');
      typed(result); assert.equal(await read('m,d,y'), '12|25|1990'); await untouched();
    });
    await check('focus moved to a field outside the group stops typing', async () => {
      const result = await type('/split', '#zip', '123456789');
      assert.match(result.error || '', /at most 5/);
      assert.equal(result.position, 5); assert.equal(await read('zip,card'), '12345|');
    });
    await check('text longer than a field never spills into the field the page focuses next', async () => {
      const result = await type('/split', '#cardnum', '42424242424242424241228');
      assert.match(result.error || '', /at most 19/); assert.equal(result.position, 19);
      assert.equal(await read('cardnum,exp'), '4242424242424242424|'); await untouched();
    });
    await check('Start with focus in the floating panel types into the field clicked before', async () => {
      const result = await type('/form', '#field', 'hello', 0, async () => {
        await route({ action: 'toggleFloatingUI' });
        await page.locator('#paste-typer-floating-ui #textInput').click();
      });
      typed(result); assert.equal(await read(), 'hello'); await untouched();
    });
    await check('a plain editable box shows each newline as a line break', async () => {
      const result = await type('/plain', '#editor', 'line one\nline two');
      typed(result); assert.equal(await read('editor'), 'line one\nline two'); assert.equal(await read('pre'), ''); await untouched();
    });
    await check('a box that preserves newlines keeps each newline as text', async () => {
      const result = await type('/plain', '#pre', 'line one\nline two');
      typed(result); assert.equal(await page.evaluate(() => pre.textContent), 'line one\nline two'); await untouched();
    });
    await check('focus moved past the next box stops typing', async () => {
      const result = await type('/split', '#s1', '112233');
      assert.match(result.error || '', /changed|rejected/i);
      assert.equal(result.position, 1); assert.equal(await read('s1,s2,s3'), '11||');
    });
  } finally {
    server.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  if (failures.length) { console.error(`${failures.length} failed`); process.exit(1); }
})().catch(error => { console.error(error); process.exit(1); });
