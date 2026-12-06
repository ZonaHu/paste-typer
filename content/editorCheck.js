// Shared by the popup's content script and the standalone demo page.
const PTEditorCheck = (() => {
  const sample = 'Café🙂\nLine B';
  const limit = 128;
  const settledAfterMs = 500;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const unavailable = 'Choose a visible, writable, empty text field or simple contenteditable.';
  const interrupted = 'Editor check stopped because the target, focus, or selection changed.';
  const oversized = 'The field returned an unexpectedly large value. Check stopped.';
  const privateField = 'Choose an empty field without sensitive information.';
  const insertFailed = 'The browser could not insert the sample in this field. Check incomplete.';
  const reasons = new Map([[interrupted, 'target-changed'], [unavailable, 'unsupported-structure'],
    [privateField, 'unsupported-structure'], [oversized, 'oversized'], [insertFailed, 'insert-failed']]);
  const opaque = [
    '.monaco-editor', '.CodeMirror', '.cm-editor', '.ace_editor', '.xterm',
    '.ql-editor', '.ck-editor__editable', '[data-slate-editor]',
    '[data-lexical-editor]', '[data-content-editable-root]', '[data-block-id]',
    '#docs-editor', '.kix-appview-editor', '#paste-typer-floating-ui'
  ].join(',');

  function targetKind(el) {
    if (el instanceof HTMLTextAreaElement) return 'Textarea';
    if (el instanceof HTMLInputElement) {
      if (el.type === 'text') return 'Text input';
      if (el.type === 'search') return 'Search input';
    }
    if (el?.isContentEditable && el.hasAttribute('contenteditable') &&
        el !== document.body && el !== document.documentElement) {
      return el.matches('.ProseMirror') ? 'ProseMirror' : 'Contenteditable';
    }
    return null;
  }

  function sensitive(el) {
    const autocomplete = el.getAttribute('autocomplete');
    if (/(?:^|\s)(?:current-password|new-password|one-time-code|cc-\S+|transaction-\S+|webauthn)(?:\s|$)/i.test(autocomplete)) return true;
    const labelledBy = (el.getAttribute('aria-labelledby') || '').split(/\s+/)
      .map(id => el.getRootNode().getElementById(id)?.textContent || '').join(' ');
    const description = [el.id, el.getAttribute('name'), el.title, el.getAttribute('aria-label'),
      el.getAttribute('placeholder'), labelledBy, ...Array.from(el.labels || [], label => label.textContent)]
      .join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
    const textSecurity = getComputedStyle(el).webkitTextSecurity;
    return /\b(pass\s*(word|code|phrase)|pwd|pin|otp|mfa|2fa|one\s*time|verification\s*code|security\s*code|credit\s*card|card\s*(number|security)|cvc|cvv|ssn|social\s*security|secret|api\s*key)\b/i.test(description) ||
      (textSecurity && textSecurity !== 'none');
  }

  function checkTarget(el, target) {
    if (!target || targetKind(el) !== target || !el.isConnected || el.ownerDocument !== document ||
        el.matches(':disabled') || el.readOnly ||
        !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) throw new Error(unavailable);
    for (let node = el; node; node = node.assignedSlot || node.parentElement || node.getRootNode().host) {
      if (node.matches(opaque) || node.matches('[inert], [aria-hidden="true" i], [aria-disabled="true" i], [aria-readonly="true" i]') ||
          node.editContext || (node !== el && node.isContentEditable) ||
          getComputedStyle(node).contentVisibility === 'hidden') throw new Error(unavailable);
      if ((node === el || node.shadowRoot) && sensitive(node)) throw new Error(privateField);
    }
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0 ||
        rect.left >= innerWidth || rect.top >= innerHeight) throw new Error(unavailable);
  }

  function read(el, rich, pm) {
    let value;
    if (rich) {
      // The browser and ProseMirror represent empty lines with <br>. Limit
      // inspection to plain paragraphs, line breaks and text in this host.
      const nodes = document.createTreeWalker(el, NodeFilter.SHOW_ALL);
      let size = 0;
      while (nodes.nextNode()) {
        const node = nodes.currentNode;
        size += node.nodeType === Node.TEXT_NODE ? 1 + node.length : 1;
        if (size > limit * 2) throw new Error(oversized);
        if (node.nodeType === Node.TEXT_NODE) continue;
        // ProseMirror can add an empty separator image and a caret placeholder
        // around terminal breaks. The actual breaks are still counted below.
        if (pm && node.matches?.('img.ProseMirror-separator[alt=""]:not([src]):not([srcset])') &&
            node.parentElement?.matches('p') && node.previousSibling?.nodeName === 'BR' &&
            node.nextSibling?.nodeName === 'BR' &&
            node.parentNode.lastChild?.matches?.('br.ProseMirror-trailingBreak')) continue;
        const hardBreak = pm && node.matches?.('br[contenteditable="false" i]');
        if (!node.matches?.('p,div,br') || (!hardBreak && (!node.isContentEditable || node.hasAttribute('contenteditable'))) ||
            node.matches('[hidden], [aria-hidden="true" i], [inert]') ||
            !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) throw new Error(unavailable);
        const style = getComputedStyle(node);
        if (style.contentVisibility === 'hidden' || style.float !== 'none' || style.position !== 'static' ||
            style.transform !== 'none' || style.clipPath !== 'none' ||
            (node.nodeName !== 'BR' && (node.parentElement !== el || style.display !== 'block'))) {
          throw new Error(unavailable);
        }
      }
      if (el.querySelector('p,div')) {
        const style = getComputedStyle(el);
        if (!['block', 'inline-block', 'flow-root'].includes(style.display) || style.columnCount !== 'auto' ||
            style.columnWidth !== 'auto' || !Array.from(el.childNodes).every(node => node.matches?.('p,div'))) {
          throw new Error(unavailable);
        }
      }
      if (pm) {
        if (!el.children.length || !Array.from(el.childNodes).every(node => node.matches?.('p'))) throw new Error(unavailable);
        value = Array.from(el.children, line => Array.from(line.childNodes, node => {
          if (node.nodeType === Node.TEXT_NODE) return node.data;
          if (node.matches('br.ProseMirror-trailingBreak:last-child, img.ProseMirror-separator')) return '';
          if (node.nodeName === 'BR') return '\n';
          throw new Error(unavailable);
        }).join('')).join('\n');
      } else {
        value = el.innerText;
      }
    } else {
      if (el.textLength > limit) throw new Error(oversized);
      value = el.value;
    }
    if (value.length > limit) throw new Error(oversized);
    return value;
  }

  // Chrome keeps a placeholder <br> in an empty editing host or paragraph.
  // Its innerText can be a newline even though the user has entered nothing.
  function emptyRichField(el) {
    const line = el.childNodes.length === 1 && el.firstChild.matches?.('p,div') ? el.firstChild : el;
    return !line.childNodes.length || (line.childNodes.length === 1 && line.firstChild.nodeName === 'BR');
  }

  async function run(el, { isCurrent = () => true, confirmPage } = {}) {
    const target = targetKind(el);
    const pm = target === 'ProseMirror';
    const rich = pm || target === 'Contenteditable';
    const expected = el instanceof HTMLInputElement ? sample.replace('\n', ' ') : sample;
    async function samePage() {
      try { return await confirmPage(); }
      catch { return false; } // The parent document may have navigated away.
    }
    function check() {
      let active = document.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      if (!isCurrent() || active !== el) throw new Error(interrupted);
      checkTarget(el, target);
      if (rich) {
        const selection = el.getRootNode().getSelection();
        if (selection?.rangeCount !== 1 || !selection.isCollapsed ||
            !el.contains(selection.anchorNode) || !el.contains(selection.focusNode)) throw new Error(interrupted);
      } else if (el.selectionStart !== el.selectionEnd) throw new Error(interrupted);
    }
    function keyEvent(type, character) {
      const letter = /^[a-z]$/i.test(character);
      const enter = character === '\n';
      const code = enter ? 'Enter' : letter ? 'Key' + character.toUpperCase() : character === ' ' ? 'Space' : '';
      const keyCode = enter ? 13 : type === 'keypress' ? character.codePointAt(0) :
        code ? character.toUpperCase().charCodeAt(0) : 0;
      return new KeyboardEvent(type, {
        key: enter ? 'Enter' : character, code, keyCode, which: keyCode, charCode: type === 'keypress' ? keyCode : 0,
        shiftKey: enter ? rich : /^[A-Z]$/.test(character), bubbles: true, composed: true, cancelable: true
      });
    }

    async function attempt(character, before) {
      const newline = character === '\n';
      let sawInput = false;
      const recordInput = () => { sawInput = true; };
      // A handler can edit directly, schedule a controlled update, or consume
      // the key without changing the value. Each case owns this character.
      async function dispatch(event) {
        check();
        const allowed = el.dispatchEvent(event);
        check();
        await wait(0);
        check();
        return allowed && !sawInput && read(el, rich, pm) === before;
      }
      el.addEventListener('input', recordInput, true);
      try {
        // Rich editors get Shift+Enter. ProseMirror owns the key binding; an
        // unbound shortcut must leave the missing break visible in the report.
        let attemptEdit = await dispatch(keyEvent('keydown', character)) && !(pm && newline) &&
          await dispatch(keyEvent('keypress', character));
        if (attemptEdit && typeof TextEvent !== 'undefined') {
          const legacy = document.createEvent('TextEvent');
          legacy.initTextEvent('textInput', true, true, window, character);
          attemptEdit = await dispatch(legacy);
        }
        if (attemptEdit && await dispatch(new InputEvent('beforeinput', {
          bubbles: true, composed: true, cancelable: true,
          inputType: newline ? 'insertLineBreak' : 'insertText', data: newline ? null : character
        }))) {
          // The field can lose focus between an asynchronous event handler and
          // its default edit. Verify again immediately before the document command.
          check();
          const inserted = newline && rich ? document.execCommand('insertLineBreak') :
            document.execCommand('insertText', false, character);
          check();
          if (!inserted && !sawInput && read(el, rich, pm) === before) throw new Error(insertFailed);
        }
        check();
        el.dispatchEvent(keyEvent('keyup', character));
        check();
      } finally {
        el.removeEventListener('input', recordInput, true);
      }
      await wait(0);
    }

    let attempted = 0;
    try {
      for (const character of expected) {
        if (confirmPage && !await samePage()) throw new Error(interrupted);
        check();
        const before = read(el, rich, pm);
        if (!attempted && (target === 'Contenteditable' ? !emptyRichField(el) : before !== '')) {
          throw new Error('The field must be empty. Choose a spare field for the sample.');
        }
        attempted++;
        await attempt(character, before);
      }
      await wait(settledAfterMs);
      if (confirmPage && !await samePage()) throw new Error(interrupted);
      check();
      return { expected, actual: read(el, rich, pm), target };
    } catch (error) {
      if (!attempted) throw error;
      return { status: 'incomplete', expected, target, reason: reasons.get(error?.message) || 'unexpected',
        attempted, actual: null };
    }
  }
  return { run };
})();
