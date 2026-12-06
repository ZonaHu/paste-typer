// Isolated content script installed only when Creator connects to this document.
(() => {
  'use strict';
  if (pasteTyper.creatorTargetInstalled) return;
  pasteTyper.creatorTargetInstalled = true;

  let pickingPort;
  const busy = () => pasteTyper.creatorRun || pasteTyper.isTyping || pasteTyper.rowFillToken ||
    pasteTyper.startingSession != null || pasteTyper.clearingSession != null || pasteTyper.pendingInput;
  const now = () => performance.timeOrigin + performance.now();
  const fieldChanged = 'The selected field, its text, or its caret changed. Pick the field again.';
  function eligible(el) {
    return (el?.tagName === 'TEXTAREA' || el?.tagName === 'INPUT' &&
      ['text', 'search', 'tel', 'url'].includes(el.type)) && targetTracker.isEditable(el) &&
      typeof el.selectionStart === 'number' && !targetTracker._closest(el,
        '.ace_editor, .CodeMirror, .cm-editor, .monaco-editor, .xterm, [aria-readonly="true"], [aria-disabled="true"]');
  }
  function describe(el) {
    const label = el.labels?.[0]?.cloneNode(true);
    label?.querySelectorAll('input, textarea, select, [contenteditable]').forEach(node => node.remove());
    return (el.getAttribute('aria-label') || label?.textContent?.trim() || el.placeholder ||
      el.name || el.id || (el.tagName === 'TEXTAREA' ? 'Text area' : 'Text field')).slice(0, 120);
  }

  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'pt-creator' || port.sender?.id !== chrome.runtime.id ||
        port.sender.url?.split('#')[0] !== chrome.runtime.getURL('creator/panel.html')) return;
    const connection = new AbortController();
    let pick, cue, pin, run;
    function send(type, extra = {}) {
      if (!connection.signal.aborted) {
        try { port.postMessage({ type, ...extra }); } catch { disconnect(); }
      }
    }
    function disarm() {
      pick?.abort();
      pick = null;
      cue?.remove();
      cue = null;
      if (pickingPort === port) pickingPort = null;
    }
    function forget() {
      pin?.listeners.abort();
      pin = null;
    }
    function release(session) {
      session.controller.abort();
      if (run === session) pasteTyper.creatorRun = run = null;
    }
    function disconnect() {
      connection.abort();
      disarm();
      run?.stop();
      forget();
    }
    function pickField() {
      if (busy() || pickingPort && pickingPort !== port) throw new Error('Another edit or field selection is in progress.');
      disarm();
      forget();
      pickingPort = port;
      pick = new AbortController();
      if (window === window.top && document.documentElement) {
        cue = document.createElement('div');
        cue.setAttribute('role', 'status');
        cue.textContent = 'Creator · Click a text field · Esc to cancel';
        cue.style.cssText = 'all:initial;position:fixed;inset:12px auto auto 50%;transform:translateX(-50%);' +
          'z-index:2147483647;pointer-events:none;padding:8px 14px;border-radius:6px;background:#182426;' +
          'color:#fff;font:500 14px/1.4 system-ui,sans-serif;max-width:85vw;text-align:center';
        // A page-level hint would be inert behind a native modal or fullscreen element.
        const surface = document.activeElement?.closest?.('dialog:modal') ||
          document.querySelector?.('dialog:modal') || document.fullscreenElement || document.documentElement;
        surface.append(cue);
      }
      window.addEventListener('click', event => {
        if (!event.isTrusted || event.detail <= 0 || event.button !== 0) return;
        // Pointerdown has already placed focus and the caret. Consume the click
        // itself so picking an unsupported button or link cannot activate it.
        event.preventDefault();
        event.stopImmediatePropagation();
        disarm();
        const field = event.composedPath()[0];
        if (!eligible(field) || field !== targetTracker.activeElement()) {
          send('pickCancelled', { message: 'Click directly in a visible text box or text area. Password fields and rich editors are unavailable.' });
          return;
        }
        const listeners = new AbortController();
        pin = { field, page: location.href, base: field.value, typed: '',
          start: field.selectionStart, end: field.selectionEnd, listeners };
        // An actual edit relinquishes ownership even if the user later restores the same text.
        field.addEventListener('input', event => {
          if (!run?.editing || event.isTrusted) {
            pin.changed = true;
            run?.stop(fieldChanged);
          }
        }, { capture: true, signal: listeners.signal });
        send('selected', { label: describe(field) });
      }, { capture: true, signal: pick.signal });
      send('armed');
    }

    function locationChanged() {
      if (!pin && !pick) return;
      const message = 'The page navigated. Pick a field on the new page.';
      if (pick) send('pickCancelled', { message });
      else if (run) run.stop(message).then(() => { if (!pin) send('lost', { message }); });
      else send('lost', { message });
      disarm();
      forget();
    }
    window.addEventListener('pagehide', locationChanged, { signal: connection.signal });
    window.addEventListener('popstate', locationChanged, { signal: connection.signal });
    window.addEventListener('hashchange', locationChanged, { signal: connection.signal });
    window.navigation?.addEventListener('currententrychange', locationChanged, { signal: connection.signal });
    // The selected field may be in a frame whose own URL stays the same on a top-page navigation.
    try {
      if (window !== window.top) window.top.navigation?.addEventListener(
        'currententrychange', locationChanged, { signal: connection.signal });
    } catch { /* The panel watches the top URL for cross-origin frames. */ }
    document.addEventListener('keydown', event => {
      if (!event.isTrusted || event.key !== 'Escape' || !(pick || run)) return;
      event.preventDefault();
      if (pick) { disarm(); send('pickCancelled', { message: 'Field selection canceled.' }); }
      else run.stop();
    }, { capture: true, signal: connection.signal });

    async function take(session, selection, plan) {
      const { field, base, page } = selection;
      const { signal } = session.controller;
      const usable = () => !signal.aborted && !document.hidden && pin === selection && !selection.changed &&
        location.href === page && eligible(field) && targetTracker.activeElement() === field;
      function verify(value, start, end = start) {
        if (!usable()) throw new Error(fieldChanged);
        if (field.value !== value) selection.changed = true;
        if (selection.changed || field.selectionStart !== start || field.selectionEnd !== end)
          throw new Error(fieldChanged);
      }
      const adapter = new StandardInputAdapter(candidate => candidate === field && usable());
      async function edit(before, after, char) {
        let at, sawInput = false;
        const observe = () => {
          sawInput = true;
          if (field.value === after) at ??= now();
        };
        field.addEventListener('input', observe);
        session.editing = true;
        try {
          const result = char === undefined ? await adapter.simulateBackspace(field) : await adapter.typeCharacter(field, char);
          if (!result.success) throw new Error(result.error || 'The page rejected the edit.');
          verify(after, after.length);
          return at ?? now();
        } catch (error) {
          // A page-owned edit or undo during a rejected key makes even a later
          // matching string ambiguous. Never erase that string in a retake.
          if (sawInput || field.value !== before) selection.changed = true;
          throw error;
        } finally {
          field.removeEventListener('input', observe);
          session.editing = false;
        }
      }
      const previous = base + selection.typed;
      if (document.hidden) throw new Error('Show the selected tab before starting a take.');
      verify(previous, selection.start, selection.end);
      const fullText = base + plan.steps.map(step => step.char).join('');
      const probe = document.createElement(field.tagName);
      if (field.tagName === 'INPUT') probe.type = field.type;
      probe.value = fullText;
      if (probe.value !== fullText || field.maxLength >= 0 && fullText.length > field.maxLength)
        throw new Error('This field cannot hold the complete take. Choose another field or shorten the text.');

      // Backspace expands partial grapheme ranges. Refuse to select a suffix whose
      // first combining character has become part of the original final grapheme.
      if (selection.typed) {
        const [from] = PTGraphemes.deletionRange(previous, base.length, previous.length);
        if (from !== base.length) throw new Error('The previous take joins an original character. Review the field before re-picking.');
        field.setSelectionRange(base.length, previous.length);
        verify(previous, base.length, previous.length);
        try { await edit(previous, base); }
        catch (error) {
          if (usable() && field.value === previous &&
              field.selectionStart === base.length && field.selectionEnd === previous.length)
            field.setSelectionRange(previous.length, previous.length);
          throw error;
        }
        selection.typed = '';
      }
      // A take always appends to the entire original value, including selected text.
      if (!usable() || field.value !== base) throw new Error(fieldChanged);
      field.setSelectionRange(base.length, base.length);
      selection.start = selection.end = base.length;
      verify(base, base.length);
      const checkPosition = () => {
        if (session.editing) return;
        try { verify(base + selection.typed, selection.start, selection.end); }
        catch { session.stop(fieldChanged); }
      };
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) session.stop('The selected tab was hidden. The take stopped.');
      }, { signal });
      document.addEventListener('focusin', checkPosition, { capture: true, signal });
      document.addEventListener('selectionchange', checkPosition, { capture: true, signal });
      document.addEventListener('pointerdown', event => {
        if (event.isTrusted) session.stop('The page was clicked. The take stopped.');
      }, { capture: true, signal });

      session.ready = true;
      send('ready', { id: session.id });
      const zero = await session.startTime;
      if (signal.aborted) throw new Error(session.message);
      let keywordMs, endMs;
      for (const [index, step] of plan.steps.entries()) {
        const wait = zero + step.dueMs - now();
        if (wait > 0) await new Promise(resolve => {
          const timer = setTimeout(wake, wait);
          function wake() {
            clearTimeout(timer);
            signal.removeEventListener('abort', wake);
            resolve();
          }
          signal.addEventListener('abort', wake, { once: true });
        });
        const expected = base + selection.typed;
        verify(expected, expected.length);
        const next = expected + step.char;
        const at = await edit(expected, next, step.char);
        selection.typed += step.char;
        selection.start = selection.end = next.length;
        endMs = Math.round(at - zero);
        if (index === plan.cueIndex) keywordMs = endMs;
      }
      // Let a controlled field reconcile its final input before announcing completion.
      await new Promise(resolve => setTimeout(resolve, 0));
      verify(fullText, fullText.length);
      return { keywordMs, endMs };
    }

    function prepare(message) {
      if (run?.completed) release(run);
      if (busy()) throw new Error('Another edit is in progress. Stop it or wait before starting.');
      if (!pin || pick) throw new Error('Pick a text field before starting a take.');
      const plan = PTCreatorTiming.plan(message.text, message.keyword, message.cueMs, message.endMs);
      const session = { id: message.id, controller: new AbortController() };
      session.startTime = new Promise(resolve => { session.start = resolve; });
      session.stop = (reason = 'Take stopped. The text typed so far is still in the field.') => {
        if (!session.controller.signal.aborted) {
          session.message = reason;
          if (session.completed) {
            release(session);
            send('stopped', { id: session.id, message: reason });
          } else {
            session.controller.abort();
            session.start();
          }
        }
        return session.done;
      };
      run = pasteTyper.creatorRun = session;
      const selected = pin;
      session.done = Promise.resolve().then(() => take(session, selected, plan)).then(
        times => ({ type: 'complete', ...times }), error => ({ type: 'error', message: error.message })
      ).then(reply => {
        if (session.controller.signal.aborted) reply = { type: 'stopped', message: session.message };
        // Audio/recording can outlast the last character. Retain Escape, Stop
        // and page guards through that tail until the panel sends finish.
        if (reply.type === 'complete') session.completed = true;
        else release(session);
        send(reply.type, { id: session.id, ...reply });
      });
    }

    port.onMessage.addListener(message => {
      if (!message || connection.signal.aborted) return;
      try {
        if (message.type === 'pick') pickField();
        if (message.type === 'prepare') prepare(message);
        if (message.type === 'finish' && run?.completed && message.id === run.id) release(run);
        if (message.type === 'stop') {
          if (pick) { disarm(); send('pickCancelled', { message: 'Field selection canceled.' }); }
          if (run && (message.id == null || message.id === run.id)) run.stop();
        }
        if (message.type === 'play') {
          if (!run?.ready || run.id !== message.id || !Number.isFinite(message.zeroEpochMs))
            throw new Error('Prepare the selected field before playing this take.');
          run.ready = false;
          run.start(message.zeroEpochMs);
        }
      } catch (error) {
        send(message.type === 'pick' ? 'pickCancelled' : 'error', { id: message.id, message: error.message });
      }
    });
    port.onDisconnect.addListener(disconnect);
  });
})();
