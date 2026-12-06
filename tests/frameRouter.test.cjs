const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function setup({ denied = false, running = false, partial = false, legacy = false, legacyFrame = 0, helperOnly = false, missingTypoRate = false, docs = false } = {}) {
  const sent = [];
  const injected = [];
  const loaded = new Set(partial ? [0] : legacy ? [legacyFrame] : []);
  const floatingLoaded = new Set(helperOnly ? [0] : []);
  const typoRateLoaded = new Set(!missingTypoRate && (partial || helperOnly) ? [0] : []);
  const injectedFiles = [];
  const session = {};
  const listeners = [];
  const connections = [];
  const frames = docs ? [
    { frameId: 0, documentId: 'docs', url: 'https://docs.google.com/document/d/fixture/edit' },
    { frameId: 7, documentId: 'docs-input', url: 'about:blank', googleDocsInputSink: true }
  ] : [
    { frameId: 0, documentId: 'parent', url: 'https://parent.test/',
      embeddedUrls: ['https://editor.test/', 'https://advert.test/'] },
    { frameId: 7, documentId: 'editor', url: 'https://editor.test/' },
    { frameId: 9, documentId: 'advert', url: 'https://advert.test/' }
  ];
  const chrome = {
    storage: { session: { get: async key => ({ [key]: session[key] }),
      set: async values => Object.assign(session, values) } },
    permissions: { contains: async ({ origins }) => !denied && origins[0] !== 'https://advert.test/*' },
    scripting: { executeScript: async ({ target, files, world }) => {
      assert.equal(world, 'ISOLATED');
      if (target.allFrames) return frames.map(frame => ({ frameId: frame.frameId,
        documentId: frame.documentId, result: frame.frameId === 0 ||
        (!denied && (docs || frame.frameId !== 9)) ? { url: frame.url,
        embeddedUrls: frame.embeddedUrls || [], googleDocsInputSink: !!frame.googleDocsInputSink } : null }));
      const id = target.frameIds[0];
      if (files) {
        injected.push(id); injectedFiles.push([...files]);
        if (files.includes('content.js')) loaded.add(id);
        if (files.includes('floating-ui.js')) floatingLoaded.add(id);
        if (files.includes('content/typoRate.js')) typoRateLoaded.add(id);
        return [];
      }
      return [{ result: { hasTyper: loaded.has(id), hasFloating: floatingLoaded.has(id), hasTypoRate: typoRateLoaded.has(id), legacyBridge: legacy && id === legacyFrame } }];
    } },
    tabs: { sendMessage: async (tabId, message, options) => {
      sent.push({ tabId, message, options });
      if (docs && message.action === 'getTargetInfo' && options.frameId === 9) {
        return { hasTarget: true, changedAt: 200, isTyping: false, focused: true };
      }
      if (message.action === 'getTargetInfo') return options.frameId === 7
        ? { hasTarget: true, changedAt: 100, isTyping: running, focused: false }
        : { hasTarget: true, changedAt: 1, isTyping: false, focused: false };
      return { success: true };
    } },
    runtime: { getURL: file => 'chrome-extension://test/' + file,
      onConnect: { addListener(fn) { connections.push(fn); } }, onMessage: { addListener(fn) { listeners.push(fn); } } }
  };
  const context = vm.createContext({ chrome, URL, Map, Set, console });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../frameRouter.js'), 'utf8'), context);
  return { router: vm.runInContext('frameRouter', context), sent, injected, injectedFiles, frames, chrome, listeners, connections,
    restart: () => vm.runInContext('new FrameRouter()', context) };
}

test('Monaco input is confined to the sending content-script document', async () => {
  const { chrome, listeners } = setup();
  let injected;
  chrome.scripting.executeScript = async options => { injected = options; return [{ result: { success: true } }]; };
  const result = await new Promise(resolve => {
    assert.equal(listeners[0]({ action: 'ptMonacoInput', token: 'chosen', text: '{', tabId: 999 },
      { tab: { id: 1 }, documentId: 'editor', url: 'https://editor.test/' }, resolve), true);
  });
  assert.equal(result.success, true);
  assert.equal(injected.world, 'MAIN');
  assert.equal(injected.target.tabId, 1);
  assert.deepEqual([...injected.target.documentIds], ['editor']);
  assert.deepEqual([...injected.args], ['chosen', '{']);
});

test('Monaco input rejects extension pages and malformed payloads', () => {
  const { chrome, listeners } = setup();
  chrome.scripting.executeScript = () => { throw new Error('must not inject'); };
  for (const [request, sender] of [
    [{ action: 'ptMonacoInput', token: 'chosen', text: '{' }, { tab: { id: 1 }, documentId: 'popup', url: 'chrome-extension://id/popup.html' }],
    [{ action: 'ptMonacoInput', token: 'chosen', text: 'whole document' }, { tab: { id: 1 }, documentId: 'editor', url: 'https://editor.test/' }],
    [{ action: 'ptMonacoInput', token: 'chosen', text: '{' }, { tab: { id: 1 }, url: 'https://editor.test/' }]
  ]) assert.equal(listeners[0](request, sender, () => {}), undefined);
});

test('start targets only the most recently selected frame and its document', async () => {
  const { router, sent } = setup();
  await router.route(1, { action: 'startTyping', text: 'abc' });
  assert.deepEqual({ ...sent.at(-1).options }, { documentId: 'editor' });
  assert.equal(sent.filter(s => s.message.action === 'startTyping').length, 1);
});

test('Google Docs Start bypasses its hidden input iframe and uses the canvas adapter in the top document', async () => {
  const { router, sent, injected } = setup({ docs: true });
  await router.route(1, { action: 'startTyping', text: 'safe test' });
  assert.deepEqual({ ...sent.at(-1).options }, { documentId: 'docs' });
  assert.deepEqual(injected, [0]);
  await router.route(1, { action: 'getTypingProgress' });
  assert.deepEqual({ ...sent.at(-1).options }, { documentId: 'docs' });
});

test('an explicit command from the Google Docs input iframe also routes to the owning document', async () => {
  const { router, sent } = setup({ docs: true });
  await router.route(1, { action: 'startTyping', text: 'safe test' }, 7);
  assert.deepEqual({ ...sent.at(-1).options }, { documentId: 'docs' });
});

test('an unrelated page does not discard an iframe merely because it has the Docs sink class', async () => {
  const { router, frames, sent } = setup();
  frames[1].googleDocsInputSink = true;
  await router.route(1, { action: 'startTyping', text: 'safe test' });
  assert.deepEqual({ ...sent.at(-1).options }, { documentId: 'editor' });
});

test('Google Docs still routes to an independently selected embedded editor', async () => {
  const { router, frames, sent } = setup({ docs: true });
  frames.push({ frameId: 9, documentId: 'embedded-editor', url: 'https://editor.test/' });
  await router.route(1, { action: 'startTyping', text: 'safe test' });
  assert.deepEqual({ ...sent.at(-1).options }, { documentId: 'embedded-editor' });
});

test('denied cross-origin access is listed, never injected', async () => {
  const { router, injected } = setup({ denied: true });
  const result = await router.prepare(1);
  assert.deepEqual([...result.missingOrigins], ['https://advert.test/*', 'https://editor.test/*']);
  assert.deepEqual(injected, [0]);
});

test('floating controls stay on the top frame, input stays in selected frame', async () => {
  const { router, sent } = setup();
  await router.route(1, { action: 'toggleFloatingUI' });
  assert.deepEqual({ ...sent.at(-1).options }, { documentId: 'parent' });
});

test('progress and stop follow the running session', async () => {
  const { router, sent } = setup({ running: true });
  for (const action of ['getTypingProgress', 'stopTyping', 'pauseTyping', 'resumeTyping']) {
    await router.route(1, { action });
    assert.deepEqual({ ...sent.at(-1).options }, { documentId: 'editor' });
  }
});

test('concurrent injection is deduplicated per frame, subsequent calls check presence', async () => {
  const { router, injected } = setup();
  await Promise.all([router.prepare(1), router.prepare(1), router.prepare(1)]);
  await router.prepare(1);
  assert.deepEqual(injected.sort(), [0, 7]);
});

test('a vanished explicitly selected frame fails instead of typing into the parent', async () => {
  const { router, sent } = setup();
  await assert.rejects(router.route(1, { action: 'startTyping' }, 42), /no longer available/);
  assert.equal(sent.filter(s => s.message.action === 'startTyping').length, 0);
});

test('navigation in a frame causes reinjection into its new document', async () => {
  const { router, injected, chrome } = setup();
  await router.prepare(1);
  const execute = chrome.scripting.executeScript;
  chrome.scripting.executeScript = async args => args.func && !args.target.allFrames
    ? [{ result: { hasTyper: false, hasFloating: false, legacyBridge: false } }] : execute(args);
  await router.prepare(1);
  assert.equal(injected.filter(id => id === 7).length, 2);
});

test('removing the remembered frame does not fall back to an older parent input', async () => {
  const { router, frames, sent } = setup();
  await router.route(1, { action: 'getActiveElement' });
  frames.splice(frames.findIndex(frame => frame.frameId === 7), 1);
  await assert.rejects(router.route(1, { action: 'startTyping' }), /removed or navigated/);
  assert.equal(sent.filter(s => s.message.action === 'startTyping').length, 0);
});

test('a second typing session is rejected instead of starting in another editor', async () => {
  const { router, sent } = setup({ running: true });
  await assert.rejects(router.route(1, { action: 'startTyping' }), /already running/);
  assert.equal(sent.filter(s => s.message.action === 'startTyping').length, 0);
});

test('remembered frame survives a service-worker restart', async () => {
  const { router, frames, restart } = setup();
  await router.route(1, { action: 'getActiveElement' });
  frames.splice(frames.findIndex(frame => frame.frameId === 7), 1);
  await assert.rejects(restart().route(1, { action: 'startTyping' }), /removed or navigated/);
});

test('partial content installation loads only the missing isolated controller once', async () => {
  const { router, injectedFiles } = setup({ partial: true });
  await Promise.all([router.ensure(1, 0), router.ensure(1, 0)]);
  await router.ensure(1, 0);
  assert.deepEqual(injectedFiles, [['floating-ui.js']]);
});

test('a missing typo-rate helper is repaired without redeclaring loaded controllers', async () => {
  const { router, injectedFiles } = setup({ partial: true, helperOnly: true, missingTypoRate: true });
  await router.ensure(1, 0);
  await router.ensure(1, 0);
  assert.deepEqual(injectedFiles, [['content/typoRate.js']]);
});

test('a transient null probe is retried without injecting into a loaded frame', async () => {
  const { router, chrome, injected } = setup();
  const execute = chrome.scripting.executeScript;
  let probes = 0;
  chrome.scripting.executeScript = async args => {
    if (args.func && !args.target.allFrames) return [{ result: ++probes === 1 ? null
      : { hasTyper: true, hasFloating: true, hasTypoRate: true, legacyBridge: false } }];
    return execute(args);
  };
  await router.ensure(1, 0);
  assert.equal(probes, 2);
  assert.equal(injected.length, 0);
});

test('missing or malformed probes require refresh without injecting or sending commands', async () => {
  for (const response of [[], [null], [{ result: null }], [{ result: {} }],
    [{ result: { hasTyper: true, hasFloating: true } }]]) {
    const { router, chrome, injected, sent } = setup();
    const execute = chrome.scripting.executeScript;
    chrome.scripting.executeScript = async args => {
      if (args.target.allFrames) return execute(args);
      assert.ok(args.func, 'must not reinject when installation state is unknown');
      return response;
    };
    await assert.rejects(router.route(1, { action: 'startTyping', text: 'must not type' }),
      /Reload the extension and refresh/);
    assert.equal(injected.length, 0);
    assert.equal(sent.filter(command => command.message.action === 'startTyping').length, 0);
  }
});

test('the actual probe handles a failed content initializer without throwing', async () => {
  const { router, chrome, sent } = setup();
  const isolated = vm.createContext({});
  assert.throws(() => vm.runInContext('const pasteTyper = (() => { throw Error("initialization failed"); })()', isolated));
  chrome.scripting.executeScript = async ({ func }) => {
    assert.equal(typeof func, 'function', 'must not redeclare failed content scripts');
    const result = vm.runInContext(`(${func.toString()})()`, isolated);
    assert.equal(result.initializationFailed, true);
    return [{ result }];
  };
  await assert.rejects(router.ensure(1, 0), /Reload the extension and refresh/);
  assert.equal(sent.length, 0);
});

test('a retry that discovers a legacy bridge still blocks typing', async () => {
  const { router, chrome, sent } = setup();
  let probes = 0;
  chrome.scripting.executeScript = async ({ func }) => {
    assert.equal(typeof func, 'function');
    return [{ result: ++probes === 1 ? null
      : { hasTyper: true, hasFloating: true, legacyBridge: true } }];
  };
  await assert.rejects(router.ensure(1, 0), /Reload the extension and refresh/);
  assert.equal(probes, 2);
  assert.equal(sent.length, 0);
});

test('an unverifiable child installation cannot redirect typing to the parent', async () => {
  const { router, chrome, sent } = setup();
  const execute = chrome.scripting.executeScript;
  chrome.scripting.executeScript = async args => args.func && args.target.frameIds?.[0] === 7
    ? [{ result: null }] : execute(args);
  await assert.rejects(router.route(1, { action: 'startTyping', text: 'must not type' }),
    /Reload the extension and refresh/);
  assert.equal(sent.filter(command => command.message.action === 'startTyping').length, 0);
});

test('a preloaded controller is not redeclared during full content installation', async () => {
  const { router, injectedFiles } = setup({ helperOnly: true });
  await router.ensure(1, 0);
  assert.ok(injectedFiles[0].includes('content.js'));
  assert.ok(!injectedFiles[0].includes('floating-ui.js'));
});

test('a legacy page-facing bridge requires refresh instead of a silent partial upgrade', async () => {
  const { router, injected, sent } = setup({ legacy: true });
  await assert.rejects(router.ensure(1, 0), /Reload the extension and refresh/);
  assert.equal(injected.length, 0);
  assert.equal(sent.length, 0);
});

test('a legacy bridge in a child frame blocks routing instead of falling back to another origin', async () => {
  const { router, sent } = setup({ legacy: true, legacyFrame: 7 });
  await assert.rejects(router.route(1, { action: 'startTyping', text: 'must not type' }), /Reload the extension and refresh/);
  assert.equal(sent.filter(command => command.message.action === 'startTyping').length, 0);
});

test('Chrome Web Store injection restrictions produce actionable guidance', async () => {
  const { router, chrome, sent } = setup();
  chrome.scripting.executeScript = async () => { throw new Error('The extensions gallery cannot be scripted.'); };
  await assert.rejects(router.route(1, { action: 'startInputNavigation' }), /Chrome Web Store.*regular website/);
  assert.equal(sent.length, 0);
});

function creatorLease(connect, url = 'chrome-extension://test/creator/panel.html#1') {
  let handle, close;
  const replies = [];
  connect({ name: 'pt-creator-lease', sender: { url }, postMessage: m => replies.push(m),
    onMessage: { addListener(fn) { handle = fn; } }, onDisconnect: { addListener(fn) { close = fn; } } });
  return { handle, close, replies };
}

test('Creator reserves its entire tab and the normal Stop command reaches the panel', async () => {
  const { router, connections } = setup();
  const lease = creatorLease(connections[0]);
  await lease.handle({ type: 'reserve', documentId: 'editor' });
  assert.equal(lease.replies.at(-1).type, 'reserved');
  for (const action of ['startTyping', 'resetTyping', 'fillMappedRow', 'navigateNext']) {
    await assert.rejects(router.route(1, { action }), /Stop the Creator take/);
  }
  const stopping = router.route(1, {action: 'stopTyping'});
  assert.equal(lease.replies.at(-1).type, 'stop');
  assert.equal(router.edits.size, 1, 'Stop waits for the ongoing Creator edit to settle');
  lease.close();
  assert.equal((await stopping).success, true);
  assert.equal((await router.route(1, { action: 'startTyping' })).success, true);
});

test('Creator rejects an inaccessible document and an ongoing edit in a different frame', async () => {
  for (const [running, doc, reason] of [[false, 'gone', /Pick the field/], [true, 'parent', /edit/]]) {
    const { router, connections } = setup({running});
    const lease = creatorLease(connections[0]);
    await lease.handle({ type: 'reserve', documentId: doc });
    assert.match(lease.replies.at(-1).message, reason);
    assert.equal(router.edits.size, 0);
  }
});

test('untrusted panels and stale lease disconnects cannot affect another take', async () => {
  const { router, connections } = setup();
  assert.equal(creatorLease(connections[0], 'https://site.test/creator/panel.html#1').handle, undefined);
  const first = creatorLease(connections[0]);
  const second = creatorLease(connections[0]);
  await first.handle({type: 'reserve', documentId: 'parent'});
  await second.handle({type: 'reserve', documentId: 'parent'});
  assert.match(second.replies.at(-1).message, /already running/);
  second.close();
  assert.equal(router.edits.size, 1);
  first.close();
});
