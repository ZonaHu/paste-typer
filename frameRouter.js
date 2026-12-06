// All tab messages are addressed to one frame; broadcasting would start typing
// in unrelated inputs and allow multiple frames to race when answering.
const PT_CONTENT_FILES = [
  'content/typoRate.js',
  'content/graphemes.js', 'content/editorCheck.js',
  'content/inputAdapter.js', 'content/targetTracker.js',
  'content/googleDocsAdapter.js', 'content/standardInputAdapter.js',
  'content/splitCodeInputAdapter.js',
  'content/monacoAdapter.js', 'content/codeMirrorAdapter.js', 'content/codeEditorAdapter.js', 'content/xtermAdapter.js',
  'content/adapterManager.js', 'floating-ui.js', 'content.js'
];

class FrameRouter {
  constructor() {
    this.pending = new Map();
    this.edits = new Map();
    this.selections = new Map();
    chrome.tabs.onRemoved?.addListener(tabId => {
      this.selections.delete(tabId);
      chrome.storage.session.remove(`ptSelectedFrame:${tabId}`);
    });
  }

  async frames(tabId) {
    // activeTab grants access to the invoked page. Scripting returns only
    // frames we may actually address, without a browsing-history permission.
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true }, world: 'ISOLATED',
      func: () => {
        let googleDocsInputSink = false;
        try {
          googleDocsInputSink = window.parent === window.top &&
            window.frameElement?.classList?.contains('docs-texteventtarget-iframe') === true;
        } catch { /* A cross-origin frame cannot identify its parent element. */ }
        const embeddedUrls = new Set(Array.from(document.querySelectorAll('iframe[src]'), iframe => iframe.src));
        // prepare() runs before the target tracker is installed. Include the selected
        // shadow-hosted iframe so the existing site-access picker can offer its origin.
        let active = document.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        if (active?.matches('iframe[src], frame[src]')) embeddedUrls.add(active.src);
        return { url: location.href, googleDocsInputSink, embeddedUrls: [...embeddedUrls] };
      }
    }).catch(error => {
      if (/extensions gallery cannot be scripted/i.test(error.message)) {
        throw new Error('Chrome does not allow Paste Typer to run on the Chrome Web Store. Open a regular website and try again.');
      }
      throw error;
    });
    return (results || []).filter(({ result }) => result && typeof result.url === 'string')
      .map(({ frameId, documentId, result }) => ({
        frameId, documentId, url: result.url, embeddedUrls: result.embeddedUrls,
        googleDocsInputSink: result.googleDocsInputSink === true
      }));
  }

  async ensure(tabId, frameId) {
    const key = `${tabId}:${frameId}`;
    if (this.pending.has(key)) return this.pending.get(key);
    const operation = (async () => {
      // Probe dependencies too: a partial load must not leave a visible panel
      // without its isolated controller or redeclare already-loaded classes.
      const probeState = async () => {
        const results = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [frameId] },
          world: 'ISOLATED',
          func: () => {
            try {
              const hasTyper = typeof pasteTyper !== 'undefined';
              return { hasTyper, hasFloating: typeof FloatingUIController !== 'undefined',
                hasTypoRate: typeof PTTypoRate !== 'undefined',
                legacyBridge: hasTyper && typeof pasteTyper.setupFloatingUIBridge === 'function' };
            } catch {
              // A failed top-level const initializer leaves an uninitialized
              // binding: even typeof throws, and reinjection cannot repair it.
              return { initializationFailed: true };
            }
          }
        });
        return results?.[0]?.result;
      };
      let state = await probeState();
      // Chrome can return a null result when an injected function fails. Retry
      // only the read-only probe; never interpret an unknown state as unloaded.
      if (state == null) state = await probeState();
      const verified = state && ['hasTyper', 'hasFloating', 'legacyBridge']
        .every(key => typeof state[key] === 'boolean');
      // Neither an unverifiable installation nor an old instance owning a
      // page-facing listener can be safely repaired by reinjecting classes.
      if (!verified || state.legacyBridge) {
        const error = new Error('Paste Typer scripts changed. Reload the extension and refresh this page.');
        error.code = 'PT_REFRESH_REQUIRED';
        throw error;
      }
      if (!state.hasTyper || !state.hasFloating || !state.hasTypoRate) {
        const files = PT_CONTENT_FILES.filter(file => {
          if (file === 'content/typoRate.js') return !state.hasTypoRate;
          if (file === 'floating-ui.js') return !state.hasFloating;
          return !state.hasTyper;
        });
        await chrome.scripting.executeScript({
          target: { tabId, frameIds: [frameId] }, world: 'ISOLATED', files
        });
      }
      return chrome.tabs.sendMessage(tabId, { action: 'getTargetInfo' }, { frameId });
    })();
    this.pending.set(key, operation);
    try { return await operation; } finally { this.pending.delete(key); }
  }

  async prepare(tabId) {
    const frames = await this.frames(tabId);
    const top = frames.find(frame => frame.frameId === 0);
    if (!top) throw new Error('The page is no longer available.');
    const topUrl = new URL(top.url);
    const topOrigin = topUrl.origin;
    // Docs owns its hidden keyboard-event iframe from the top document. That
    // iframe can report a newer editable target, but treating it as an ordinary
    // field bypasses the Docs adapter and produces a false rejection.
    const docsPage = topUrl.hostname === 'docs.google.com' &&
      /^\/(document|presentation)\//.test(topUrl.pathname);
    const docsInputSinkFrameIds = docsPage
      ? frames.filter(frame => frame.googleDocsInputSink).map(frame => frame.frameId) : [];
    const routableFrames = frames.filter(frame => !docsInputSinkFrameIds.includes(frame.frameId));
    const missing = new Set();
    const available = [];
    for (const frame of routableFrames) {
      for (const url of frame.embeddedUrls || []) {
        let origin;
        try { origin = new URL(url).origin; } catch { continue; }
        if (!/^https?:/.test(url) || origin === topOrigin || origin === 'null') continue;
        const pattern = `${origin}/*`;
        if (!await chrome.permissions.contains({ origins: [pattern] })) missing.add(pattern);
      }
    }
    await Promise.all(routableFrames.map(async frame => {
      let origin;
      try { origin = new URL(frame.url).origin; } catch { return; }
      if (!/^https?:/.test(frame.url) && !frame.url.startsWith('about:')) return;
      if (origin !== topOrigin && origin !== 'null') {
        const pattern = `${origin}/*`;
        if (!await chrome.permissions.contains({ origins: [pattern] })) {
          missing.add(pattern);
          return;
        }
      }
      try {
        const info = await this.ensure(tabId, frame.frameId);
        available.push({ ...frame, info });
      } catch (error) {
        // Sandboxed, removed or inaccessible frames must not prevent the main
        // page from working. Failure of the main frame should remain visible.
        if (frame.frameId === 0 || error.code === 'PT_REFRESH_REQUIRED') throw error;
      }
    }));
    return { available, missingOrigins: [...missing].sort(), docsInputSinkFrameIds };
  }

  async focusedEditorPath(tabId, documentIds, run) {
    if (run?.shadowProbe) {
      // Revalidate the original documents and frame elements before each edit.
      // A same-URL sibling or replacement iframe cannot inherit this binding.
      const checks = await chrome.scripting.executeScript({
        target: { tabId, documentIds }, world: 'ISOLATED', args: [run.shadowProbe],
        func: probe => {
          const bound = targetTracker.editorCheckFrame;
          if (bound?.probe !== probe) return false;
          const active = targetTracker.activeElement();
          return active?.isConnected && (bound.frame ? bound.frame.deref() === active :
            !active.matches('iframe, frame'));
        }
      });
      return documentIds.every(id => checks.some(check => check.documentId === id && check.result === true))
        ? documentIds : [];
    }
    // A toolbar popup can own focus while each frame still remembers its
    // active element. Follow the active frame elements from the top down.
    const snapshots = await chrome.scripting.executeScript({
      target: { tabId, documentIds }, world: 'ISOLATED',
      func: () => {
        // Comparing indexed WindowProxy objects works across origins without
        // reading another document or exposing a selector or a field value.
        function childIndex(parent, child) {
          for (let i = 0; i < parent.length; i++) if (parent[i] === child) return i;
          return -1;
        }
        let path = '';
        for (let child = window; child !== window.top; child = child.parent) {
          const index = childIndex(child.parent, child);
          if (index < 0) return null;
          path = '/' + index + path;
        }
        const active = targetTracker.activeElement();
        if (!active?.isConnected) return null;
        const child = active.matches('iframe, frame') ? childIndex(window, active.contentWindow) : null;
        return { path, child };
      }
    });
    const documents = [];
    let path = '';
    while (true) {
      const matches = snapshots.filter(item => item.result?.path === path);
      if (matches.length !== 1) return [];
      const { documentId, result } = matches[0];
      documents.push(documentId);
      if (result.child === null) return documents;
      if (result.child === -1 && !run.checkDocuments) return this.shadowEditorPath(tabId, documentIds, run);
      if (!Number.isInteger(result.child) || result.child < 0) return [];
      path += '/' + result.child;
    }
  }

  async shadowEditorPath(tabId, documentIds, run) {
    // Chrome omits shadow-hosted frames from Window's indexed children. Ask the
    // actual focused WindowProxy for a one-use receipt from its isolated world.
    // These read-only messages contain no edit token, document ID or page data.
    const probe = crypto.randomUUID();
    const target = { tabId, documentIds };
    const registered = await chrome.scripting.executeScript({
      target, world: 'ISOLATED', args: [probe],
      func: probe => {
        const active = targetTracker.activeElement();
        if (!active?.isConnected) return null;
        const frame = active.matches('iframe, frame') ? active : null;
        const receipt = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
        targetTracker.editorCheckFrame = { probe, frame: frame && new WeakRef(frame) };
        if (window !== window.top) {
          function reply(event) {
            if (!event.isTrusted || event.source !== window.parent || event.data?.ptFrameProbe !== probe) return;
            window.removeEventListener('message', reply, true);
            window.parent.postMessage({ ptFrameReply: probe, receipt }, event.origin === 'null' ? '*' : event.origin);
          }
          window.addEventListener('message', reply, { capture: true, signal: AbortSignal.timeout(2000) });
        }
        return { receipt, origin: window.origin };
      }
    });
    const links = await chrome.scripting.executeScript({
      target, world: 'ISOLATED', args: [probe],
      func: async probe => {
        const bound = targetTracker.editorCheckFrame;
        if (bound?.probe !== probe) return false;
        if (!bound.frame) return { leaf: true };
        const frame = bound.frame.deref();
        if (!frame?.isConnected || targetTracker.activeElement() !== frame || !frame.contentWindow) return false;
        const child = frame.contentWindow;
        const listener = new AbortController();
        try {
          return await new Promise(resolve => {
            const timer = setTimeout(() => resolve(false), 500);
            window.addEventListener('message', event => {
              if (!event.isTrusted || event.source !== child || event.data?.ptFrameReply !== probe ||
                  typeof event.data.receipt !== 'string') return;
              clearTimeout(timer);
              resolve(targetTracker.activeElement() === frame &&
                { receipt: event.data.receipt, origin: event.origin });
            }, { capture: true, signal: listener.signal });
            child.postMessage({ ptFrameProbe: probe }, '*');
          });
        } finally { listener.abort(); }
      }
    });
    const chain = [];
    let doc = registered.find(item => item.frameId === 0);
    while (doc?.result && !chain.includes(doc.documentId)) {
      chain.push(doc.documentId);
      const link = links.find(item => item.documentId === doc.documentId);
      if (link?.result?.leaf === true) {
        run.shadowProbe = probe;
        return chain;
      }
      if (typeof link?.result?.receipt !== 'string') return [];
      const matches = registered.filter(item => item.result?.receipt === link.result.receipt &&
        item.result.origin === link.result.origin);
      if (matches.length !== 1) return [];
      [doc] = matches;
    }
    return [];
  }

  async route(tabId, message, preferredFrameId) {
    const active = this.edits.get(tabId);
    if (active?.action === 'fillMappedRow' &&
        (message.action === 'stopTyping' || message.action === 'stopMappedRow' && message.token === active.token)) {
      active.stopped = true;
      if (active.sent) {
        await chrome.tabs.sendMessage(tabId, { action: 'stopMappedRow', token: active.token },
          { documentId: active.documentId }).catch(() => {}); // The document may already have gone away.
      } else if (message.action === 'stopTyping') {
        // The pending row may still be discovering a session in an iframe.
        // The tab shortcut stops that session too. The row window only cancels its own token.
        await this.dispatch(tabId, message);
      }
      await active.done.catch(() => {});
      return { success: true };
    }
    if (active && message.action === 'stopTyping') {
      active.stopped = true;
      if (active.sent) {
        await chrome.tabs.sendMessage(tabId, message, active.target);
      } else {
        // This admission may still be discovering an earlier ordinary session.
        await this.dispatch(tabId, message, preferredFrameId);
      }
      if (this.edits.get(tabId) === active) this.edits.delete(tabId);
      return { success: true };
    }
    const edit = ['startTyping', 'resetTyping', 'fillMappedRow', 'checkEditor'].includes(message.action);
    if (!edit) return this.dispatch(tabId, message, preferredFrameId);
    if (active) throw new Error('Another edit is already running. Stop it or wait before starting.');
    // Reserve the tab before probing its frames. Two simultaneous starts must
    // not both see it idle and then edit different documents.
    const run = { action: message.action, token: message.token, documentId: message.documentId };
    this.edits.set(tabId, run);
    let onNavigation;
    if (message.action === 'checkEditor') {
      // A top-level SPA route change can leave a cross-origin editor iframe alive.
      const token = crypto.randomUUID();
      run.token = token;
      message = { ...message, token };
      onNavigation = (changedId, change) => {
        if (changedId !== tabId || (!change.url && change.status !== 'loading')) return;
        run.stopped = true;
        if (run.sent) chrome.tabs.sendMessage(tabId, { action: 'cancelEditorCheck', token }, run.target).catch(() => {});
      };
      chrome.tabs.onUpdated?.addListener(onNavigation);
    }
    try {
      run.done = this.dispatch(tabId, message, preferredFrameId, run);
      const result = await run.done;
      if (onNavigation && run.stopped) {
        const partial = result?.result;
        if (!run.target?.documentId || result?.success !== true || partial?.status !== 'incomplete' ||
            partial.actual !== null || !Number.isInteger(partial.attempted) || partial.attempted <= 0) {
          throw new Error('Editor check interrupted. Select the editor again.');
        }
      }
      return result;
    } finally {
      if (onNavigation) chrome.tabs.onUpdated?.removeListener(onNavigation);
      if (this.edits.get(tabId) === run) this.edits.delete(tabId);
    }
  }

  async dispatch(tabId, message, preferredFrameId, run) {
    const { available, docsInputSinkFrameIds } = await this.prepare(tabId);
    if (message.action === 'fillMappedRow' || message.action === 'stopMappedRow') {
      const top = available.find(frame => frame.frameId === 0 && frame.documentId === message.documentId);
      if (!top || top.url !== message.page) throw new Error('Return to the original form page and retry.');
      const target = { documentId: top.documentId };
      if (message.action === 'fillMappedRow') {
        if (run.stopped) throw new Error('Row stopped. Review the form before retrying.');
        if (available.some(frame => frame.info.isTyping)) throw new Error('Another edit is in progress.');
        await chrome.scripting.executeScript({ target: { tabId, documentIds: [top.documentId] }, files: ['rows/fields.js'] });
        if (run.stopped) throw new Error('Row stopped. Review the form before retrying.');
        run.sent = true;
      }
      return chrome.tabs.sendMessage(tabId, message, target);
    }
    if (message.action === 'resetTyping' && available.some(candidate => candidate.info.checkingEditor)) {
      throw new Error('An editor check is in progress.');
    }
    if (message.action === 'checkEditor' && available.some(candidate => candidate.info.isTyping)) {
      throw new Error('Another edit is in progress. Finish it before checking the editor.');
    }
    if (message.action === 'resetTyping' && available.some(candidate => candidate.info.isFillingRow)) {
      throw new Error('A row is being filled. Stop it or wait before clearing.');
    }
    if (message.action === 'startTyping' && available.some(candidate => candidate.info.isTyping)) {
      throw new Error('Typing is already running. Stop it before selecting another editor.');
    }
    let frame;
    if (message.action === 'checkEditor') {
      run.checkDocuments = await this.focusedEditorPath(tabId, available.map(candidate => candidate.documentId), run);
      const documentId = run.checkDocuments.at(-1);
      if (!documentId) throw new Error('The focused editor frame is unavailable. Check site access and select the editor again.');
      frame = available.find(candidate => candidate.documentId === documentId);
    } else if (message.action === 'toggleFloatingUI') {
      frame = available.find(candidate => candidate.frameId === 0);
    } else if (preferredFrameId !== undefined) {
      frame = available.find(candidate => candidate.frameId === preferredFrameId);
      if (!frame && docsInputSinkFrameIds.includes(preferredFrameId)) {
        frame = available.find(candidate => candidate.frameId === 0);
      }
    } else {
      // Progress and stop/pause/resume stay with the running session. A new
      // start follows the most recently selected editor, not an old session.
      if (message.action !== 'startTyping' && message.action !== 'getActiveElement') {
        frame = available.find(candidate => candidate.info.isTyping);
      }
      if (!frame) {
        const selected = available.filter(candidate => candidate.info.hasTarget || candidate.info.invalidTarget);
        selected.sort((a, b) => b.info.changedAt - a.info.changedAt ||
          Number(b.info.focused) - Number(a.info.focused));
        const top = available.find(candidate => candidate.frameId === 0);
        const selectionKey = `ptSelectedFrame:${tabId}`;
        const stored = chrome.storage?.session ? await chrome.storage.session.get(selectionKey) : {};
        const previous = stored[selectionKey] || this.selections.get(tabId);
        const latest = selected[0];
        if (previous && previous.topDocument === top?.documentId &&
            !available.some(candidate => candidate.documentId === previous.documentId) &&
            (!latest || latest.info.changedAt <= previous.changedAt)) {
          throw new Error('The selected editor was removed or navigated. Click an editor and try again.');
        }
        frame = latest || top;
        if (latest) {
          const selection = { documentId: latest.documentId,
            topDocument: top?.documentId, changedAt: latest.info.changedAt };
          this.selections.set(tabId, selection);
          if (chrome.storage?.session) await chrome.storage.session.set({ [selectionKey]: selection });
        }
      }
    }
    if (!frame) throw new Error('The selected frame is no longer available. Reopen Paste Typer.');
    // documentId prevents a navigation between probe and command from typing
    // into a different document that happens to reuse the same frameId.
    const target = frame.documentId ? { documentId: frame.documentId } : { frameId: frame.frameId };
    if (message.action === 'checkEditor') {
      const tab = await chrome.tabs.get(tabId);
      run.topUrl = available.find(candidate => candidate.frameId === 0)?.url;
      if (!tab.active || !run.topUrl || tab.url !== run.topUrl) {
        throw new Error('The test tab changed. Open the test page and select its editor again.');
      }
    }
    if (run) {
      if (run.stopped) throw new Error('The edit was stopped.');
      run.sent = true;
      run.target = target;
    }
    const response = await chrome.tabs.sendMessage(tabId, message, target);
    if (message.action === 'checkEditor' && response?.success) {
      return { ...response, hostUrl: run.topUrl, editorUrl: frame.url, embedded: frame.frameId !== 0 };
    }
    return response;
  }
}

const frameRouter = new FrameRouter();

// Runs in the selected frame's MAIN world: content scripts cannot access the
// page's Monaco instances. Never search other frames or fall back to another
// editor when the selected input disappears.
async function simulateMonacoInput(token, text) {
  const element = Array.from(document.querySelectorAll('textarea.inputarea'))
    .find(candidate => candidate.getAttribute('data-paste-typer-target') === token);
  const root = element?.closest('.monaco-editor');
  const api = window.monaco;
  const editor = root && api?.editor?.getEditors?.()
    .find(candidate => candidate.getDomNode() === root);
  if (!editor || !element.isConnected) {
    return { success: false, error: 'Cannot access the selected Monaco editor. No text was inserted.' };
  }
  const model = editor.getModel();
  if (!model || editor.getOption(api.editor.EditorOption.readOnly)) {
    return { success: false, error: 'The selected Monaco editor is not editable.' };
  }
  const option = name => editor.getOption(api.editor.EditorOption[name]);
  const selection = editor.getSelection();
  const before = model.getValue();
  const start = model.getOffsetAt(selection.getStartPosition());
  const end = model.getOffsetAt(selection.getEndPosition());
  const inserted = text.replace(/\r\n|\r|\n/g, model.getEOL());
  const expected = before.slice(0, start) + inserted + before.slice(end);
  const saved = {
    autoIndent: ['none', 'keep', 'brackets', 'advanced', 'full'][option('autoIndent')],
    autoClosingBrackets: option('autoClosingBrackets'),
    autoClosingQuotes: option('autoClosingQuotes'),
    autoClosingOvertype: option('autoClosingOvertype'),
    autoSurround: option('autoSurround'),
    formatOnType: option('formatOnType'),
    acceptSuggestionOnEnter: option('acceptSuggestionOnEnter')
  };
  try {
    // Suppress editor-generated characters only during this synchronous input.
    // Restoration does not depend on Stop, navigation or worker lifetime.
    editor.updateOptions({ autoIndent: 'none', autoClosingBrackets: 'never',
      autoClosingQuotes: 'never', autoClosingOvertype: 'never', autoSurround: 'never',
      formatOnType: false, acceptSuggestionOnEnter: 'off' });
    const key = text === '\n' ? 'Enter' : text;
    const keyCode = text === '\n' ? 13 : /^[a-z]$/i.test(text) ? text.toUpperCase().charCodeAt(0)
      : /^[0-9]$/.test(text) ? text.charCodeAt(0) : 0;
    const code = text === '\n' ? 'Enter' : /^[a-z]$/i.test(text) ? `Key${text.toUpperCase()}`
      : /^[0-9]$/.test(text) ? `Digit${text}` : '';
    const keyboard = type => new KeyboardEvent(type, { key, code, keyCode, which: keyCode,
      bubbles: true, cancelable: true });
    const versionBeforeKey = model.getVersionId();
    const accepted = element.dispatchEvent(keyboard('keydown'));
    // Monaco handles Enter in keydown. Printable characters (and literal tabs)
    // need the text-input stage that untrusted KeyboardEvents cannot generate.
    if (model.getVersionId() !== versionBeforeKey) {
      if (model.getValue() !== expected) {
        return { success: false, error: 'The Monaco editor changed or rejected the typed text.' };
      }
    } else if (accepted) {
      element.setRangeText(text, element.selectionStart, element.selectionEnd, 'end');
      element.dispatchEvent(new InputEvent('input', { data: text,
        inputType: 'insertText', bubbles: true }));
    } else {
      return { success: false, error: 'The editor intercepted the simulated key.' };
    }
    element.dispatchEvent(keyboard('keyup'));
  } finally {
    editor.updateOptions(saved);
  }
  await Promise.resolve();
  return element.isConnected && model.getValue() === expected
    ? { success: true }
    : { success: false, error: 'The Monaco editor changed or rejected the typed text.' };
}

// CodeMirror 6.36 exposes cmView; 6.41 uses cmTile. These page-owned DOM
// expandos are hidden from isolated content scripts. Resolve the public view
// API from that one element, then verify its identity before dispatching.
async function editCodeMirror(token, operation, text) {
  try {
    const resolveTarget = () => {
      const matches = Array.from(document.querySelectorAll('.cm-content'))
        .filter(element => element.getAttribute('data-paste-typer-target') === token);
      const element = matches.length === 1 ? matches[0] : null;
      const candidate = element?.cmView?.rootView?.view || element?.cmTile?.root?.view;
      const view = candidate?.constructor?.findFromDOM?.(element);
      return element?.isConnected && element.ownerDocument === document && view && view === candidate &&
        view.contentDOM === element && view.dom === element.closest('.cm-editor') && view.root === document
        ? { element, view } : null;
    };
    const selected = resolveTarget();
    if (!selected) {
      return { success: false, error: 'Cannot access the selected CodeMirror editor. No text was inserted.' };
    }
    const { element, view } = selected;
    const isCurrent = () => {
      const current = resolveTarget();
      return current?.element === element && current.view === view;
    };
    const unavailable = () => ({ success: false,
      error: 'The selected CodeMirror editor changed or was removed before the edit was confirmed.' });
    let state = view.state;
    if (state.readOnly || !element.isContentEditable) {
      return { success: false, error: 'The selected CodeMirror editor is not editable.' };
    }
    if (operation === 'focus') {
      // Model selection survives blur. Restoring a DOM Range could overwrite it
      // or point at a line CodeMirror replaced during its last redraw.
      view.focus();
      await Promise.resolve();
      return isCurrent() ? { success: true } : unavailable();
    }
    let spec;
    if (operation === 'type') {
      spec = state.replaceSelection(text === '\n' ? state.lineBreak : text);
    } else if (operation === 'backspace') {
      spec = state.changeByRange(range => {
        const from = range.empty ? view.moveByChar(range, false).head : range.from;
        return { changes: { from, to: range.to, insert: '' }, range: state.selection.constructor.cursor(from) };
      });
    } else {
      // Match Select All followed by deletion. The explicit selection also
      // keeps Clear separate from the preceding typing group in native history.
      const selection = state.selection.constructor.single(0, state.doc.length);
      view.dispatch({ selection, userEvent: 'select' });
      await Promise.resolve();
      if (!isCurrent()) return unavailable();
      if (!view.state.selection.eq(selection)) {
        return { success: false, error: 'The selected CodeMirror editor did not accept Select All.' };
      }
      state = view.state;
      spec = state.replaceSelection('');
    }
    const expectedDoc = state.changes(spec.changes).apply(state.doc);
    const expectedSelection = spec.selection;
    const userEvent = operation === 'type' ? 'input.type' : operation === 'backspace' ? 'delete.backward' : 'delete.selection';
    view.dispatch({ ...spec, userEvent, scrollIntoView: true });
    // Hosts may restore controlled state or remove this view in a microtask.
    // Confirm after that work, before the typing engine advances its progress.
    await Promise.resolve();
    if (!isCurrent()) return unavailable();
    // Respect transaction filters and host dispatchers, but do not report an
    // ignored/rewritten edit as successful and advance past missing text.
    if (!view.state.doc.eq(expectedDoc) || !view.state.selection.eq(expectedSelection)) {
      return { success: false, error: 'The selected CodeMirror editor did not accept the requested edit.' };
    }
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message || 'CodeMirror input failed.' };
  }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action !== 'ptMonacoInput') return;
  // Only content scripts in their own document may request these edits. A
  // popup cannot choose a tab, frame, or document through this message.
  if (!sender.tab || !sender.documentId || !/^https?:|^about:/.test(sender.url || '') ||
      typeof request.token !== 'string' || typeof request.text !== 'string' ||
      request.text.length === 0 || /[\uD800-\uDFFF]/u.test(request.text)) return;
  // A grapheme can contain arbitrarily many combining marks. Check its actual
  // boundary instead of imposing a code-unit limit or splitting emoji sequences.
  const parts = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    .segment(request.text)[Symbol.iterator]();
  parts.next();
  if (!parts.next().done) return;
  chrome.scripting.executeScript({
    target: { tabId: sender.tab.id, documentIds: [sender.documentId] },
    world: 'MAIN', func: simulateMonacoInput, args: [request.token, request.text]
  }).then(results => sendResponse(results[0]?.result ||
    { success: false, error: 'The selected editor is no longer available.' }))
    .catch(error => sendResponse({ success: false, error: error.message }));
  return true;
});

function isCodeMirrorCharacter(text) {
  // Unicode mode rejects lone UTF-16 surrogates while accepting complete pairs.
  // Chrome 106 supports Segmenter but predates String.prototype.isWellFormed.
  return typeof text === 'string' && text.length > 0 && !/[\uD800-\uDFFF]/u.test(text) &&
    Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)).length === 1;
}

// Ace and CodeMirror 5 keep their editor object on the editor element, out of
// reach of isolated content scripts. Edit literally through that object, like
// the CodeMirror 6 bridge, and confirm the exact result before reporting it.
async function editCodeEditor(token, operation, text) {
  try {
    // Follow the marked shadow hosts from the document down to the editor. A
    // closed shadow root cannot be entered from the page's world.
    const marked = (root, selector, attribute) => Array.from(root.querySelectorAll(selector))
      .filter(element => element.getAttribute(attribute) === token);
    let root = document;
    for (let hosts; (hosts = marked(root, '[data-paste-typer-host]', 'data-paste-typer-host')).length;) {
      if (hosts.length !== 1) return { success: false, error: 'Cannot access the selected code editor. No text was inserted.' };
      if (!hosts[0].shadowRoot) return { success: false, error: 'This code editor is inside a closed web component, which Paste Typer cannot reach. No text was inserted.' };
      root = hosts[0].shadowRoot;
    }
    const matches = marked(root, 'textarea', 'data-paste-typer-target');
    const element = matches.length === 1 && matches[0].isConnected ? matches[0] : null;
    const aceRoot = element?.closest('.ace_editor'), ace = aceRoot?.env?.editor;
    const cmRoot = element?.closest('.CodeMirror'), cm = cmRoot?.CodeMirror;
    let editor = null;
    if (ace && ace.container === aceRoot && ace.textInput?.getElement?.() === element) {
      const doc = ace.session.doc, Range = ace.getSelectionRange().constructor;
      editor = { readOnly: () => ace.getReadOnly(), value: () => ace.getValue(), focus: () => ace.focus(),
        newline: doc.getNewLineCharacter(),
        selection: () => { const range = ace.getSelectionRange(); return [doc.positionToIndex(range.start), doc.positionToIndex(range.end)]; },
        replace: (from, to, insert) => {
          const start = doc.indexToPosition(from), end = doc.indexToPosition(to);
          const caret = ace.session.replace(new Range(start.row, start.column, end.row, end.column), insert);
          ace.selection.setRange(new Range(caret.row, caret.column, caret.row, caret.column));
        } };
    } else if (cm && cm.getWrapperElement() === cmRoot && cm.getInputField() === element) {
      editor = { readOnly: () => !!cm.getOption('readOnly'), value: () => cm.getValue(), focus: () => cm.focus(),
        newline: cm.lineSeparator(),
        selection: () => [cm.indexFromPos(cm.getCursor('from')), cm.indexFromPos(cm.getCursor('to'))],
        replace: (from, to, insert) => {
          cm.replaceRange(insert, cm.posFromIndex(from), cm.posFromIndex(to), insert ? '+input' : '+delete');
          cm.setCursor(cm.posFromIndex(from + insert.length));
        } };
    }
    if (!editor) return { success: false, error: 'Cannot access the selected code editor. No text was inserted.' };
    if (editor.readOnly()) return { success: false, error: 'The selected code editor is not editable.' };
    const focused = () => {
      let active = document.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      return active === element;
    };
    // Clear is an explicit action from the floating panel. Restore its target
    // inside the same request; ordinary typing must never reclaim lost focus.
    if (operation === 'focus' || operation === 'clear') {
      editor.focus();
      await Promise.resolve();
    }
    if (!element.isConnected || editor.readOnly() || !focused()) {
      return { success: false, error: 'The selected code editor lost focus or became unavailable. Typing stopped.' };
    }
    if (operation === 'focus') return { success: true };
    const before = editor.value();
    let [from, to] = operation === 'clear' ? [0, before.length] : editor.selection();
    if (operation === 'backspace' && from === to) {
      const graphemes = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(before.slice(0, to)));
      from = graphemes.length ? graphemes[graphemes.length - 1].index : to;
    }
    const insert = operation === 'type' ? text.replace(/\n/g, editor.newline) : '';
    editor.replace(from, to, insert);
    await Promise.resolve();
    const [start, end] = editor.selection();
    return element.isConnected && !editor.readOnly() && focused() &&
      editor.value() === before.slice(0, from) + insert + before.slice(to) &&
      start === from + insert.length && end === start ? { success: true }
      : { success: false, error: 'The selected code editor did not accept the requested edit.' };
  } catch (error) {
    return { success: false, error: error.message || 'Code editor input failed.' };
  }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!['ptCodeMirrorInput', 'ptCodeEditorInput'].includes(request.action)) return;
  if (!sender.tab || !sender.documentId || !/^(https?:|about:)/.test(sender.url || '') ||
      typeof request.token !== 'string' || !request.token || request.token.length > 128 ||
      !['focus', 'type', 'backspace', 'clear'].includes(request.operation) ||
      (request.operation === 'type' ? !isCodeMirrorCharacter(request.text) : request.text !== undefined)) return;
  // Only the isolated content script can invoke this bridge. Page messages and
  // caller-provided tab/frame IDs never route edits into a different document.
  chrome.scripting.executeScript({
    target: { tabId: sender.tab.id, documentIds: [sender.documentId] },
    world: 'MAIN', func: request.action === 'ptCodeEditorInput' ? editCodeEditor : editCodeMirror,
    args: [request.token, request.operation, request.text || '']
  }).then(results => sendResponse(results[0]?.result ||
    { success: false, error: 'The selected editor is no longer available.' }))
    .catch(error => sendResponse({ success: false, error: error.message }));
  return true;
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'ptCheckEditorPage') {
    // Confirm the selected ancestor chain for this running check only.
    const run = frameRouter.edits.get(sender.tab?.id);
    if (run?.action !== 'checkEditor' || run.token !== request.token ||
        !sender.documentId || run.target?.documentId !== sender.documentId) {
      sendResponse(false);
      return;
    }
    Promise.all([chrome.tabs.get(sender.tab.id), frameRouter.focusedEditorPath(sender.tab.id, run.checkDocuments, run)])
      .then(([tab, documents]) => sendResponse(!run.stopped && tab.active &&
        tab.url === run.topUrl && documents.at(-1) === sender.documentId))
      .catch(() => sendResponse(false));
    return true;
  }
  if (request.action === 'ptRows') {
    if (sender.url?.split('#')[0] !== chrome.runtime.getURL('rows/panel.html') ||
        !Number.isInteger(request.tabId) || !request.documentId) return;
    const action = { fill: 'fillMappedRow', stop: 'stopMappedRow' }[request.request?.action];
    if (action !== 'fillMappedRow' && action !== 'stopMappedRow') return;
    frameRouter.route(request.tabId, { ...request.request, action, documentId: request.documentId })
      .then(sendResponse).catch(error => sendResponse({ error: error.message }));
    return true;
  }
  if (!['ptRoute', 'ptPrepare'].includes(request.action)) return;
  const extensionPage = sender.url && sender.url.startsWith(chrome.runtime.getURL(''));
  if (request.action === 'ptPrepare' && !extensionPage) return;
  if (!extensionPage && !sender.tab) return;
  const tabId = extensionPage ? request.tabId : sender.tab.id;
  if (!Number.isInteger(tabId)) return;
  const actions = ['startTyping', 'stopTyping', 'pauseTyping', 'resumeTyping',
    'resetTyping', 'getActiveElement', 'findAndHighlightInputs', 'getTypingProgress',
    'startInputNavigation', 'stopInputNavigation', 'selectCurrentInput',
    'navigatePrevious', 'navigateNext', 'toggleFloatingUI', 'checkEditor'];
  if (request.message?.action === 'checkEditor' && sender.url !== chrome.runtime.getURL('popup.html')) return;
  if (request.action === 'ptRoute' && !actions.includes(request.message?.action)) return;
  const operation = request.action === 'ptPrepare'
    ? frameRouter.prepare(tabId).then(result => ({ success: true, missingOrigins: result.missingOrigins }))
    : frameRouter.route(tabId, request.message, request.frameId);
  operation.then(sendResponse).catch(error => sendResponse({ success: false, error: error.message }));
  return true;
});
