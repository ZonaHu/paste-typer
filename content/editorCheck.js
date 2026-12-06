// Shared by the popup's content script and the standalone demo page.
const PTEditorCheck = (() => {
  const sample = 'Café🙂\nLine B';
  const limit = 128;
  const settledAfterMs = 500;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const unavailable = 'Choose a visible, writable, empty text field or simple contenteditable.';
  const interrupted = 'Editor check stopped because the target, focus, or selection changed.';
  const oversized = 'The field returned an unexpectedly large value. Check stopped.';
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
        el !== document.body && el !== document.documentElement) return 'Contenteditable';
    return null;
  }

  function sensitive(el) {
    const autocomplete = el.getAttribute('autocomplete');
    if (/(?:^|\s)(?:current-password|new-password|one-time-code|cc-\S+|transaction-\S+|webauthn)(?:\s|$)/i.test(autocomplete)) return true;
    const labelledBy = (el.getAttribute('aria-labelledby') || '').split(/\s+/)
      .map(id => document.getElementById(id)?.textContent || '').join(' ');
    const description = [el.id, el.getAttribute('name'), el.title, el.getAttribute('aria-label'),
      el.getAttribute('placeholder'), labelledBy, ...Array.from(el.labels || [], label => label.textContent)]
      .join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
    const textSecurity = getComputedStyle(el).webkitTextSecurity;
    return /\b(pass\s*(word|code|phrase)|pwd|pin|otp|mfa|2fa|one\s*time|verification\s*code|security\s*code|credit\s*card|card\s*(number|security)|cvc|cvv|ssn|social\s*security|secret|api\s*key)\b/i.test(description) ||
      (textSecurity && textSecurity !== 'none');
  }

  function checkTarget(el, target) {
    if (!target || targetKind(el) !== target || !el.isConnected || el.getRootNode() !== document ||
        el.closest(opaque) || el.parentElement?.isContentEditable || el.editContext ||
        el.closest('[inert], [aria-hidden="true" i], [aria-disabled="true" i], [aria-readonly="true" i]') ||
        el.matches(':disabled') || el.readOnly || getComputedStyle(el).contentVisibility === 'hidden' ||
        !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) throw new Error(unavailable);
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0 ||
        rect.left >= innerWidth || rect.top >= innerHeight) throw new Error(unavailable);
    if (sensitive(el)) throw new Error('Choose an empty field without sensitive information.');
  }

  function read(el, rich) {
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
        if (!node.matches?.('p,div,br') || !node.isContentEditable || node.hasAttribute('contenteditable') ||
            node.matches('[hidden], [aria-hidden="true" i], [inert]') ||
            !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) throw new Error(unavailable);
        const style = getComputedStyle(node);
        if (style.contentVisibility === 'hidden' || style.float !== 'none' || style.position !== 'static' ||
            style.transform !== 'none' || style.clipPath !== 'none' ||
            (node.nodeName !== 'BR' && (node.parentElement !== el || style.display !== 'block'))) {
          throw new Error(unavailable);
        }
      }
      const lineText = line => {
        // A terminal <br> holds the caret in an empty line. A real break at
        // the end of a paragraph is followed by this extra placeholder.
        const text = line.innerText;
        return line.lastChild?.nodeName === 'BR' && text.endsWith('\n') ? text.slice(0, -1) : text;
      };
      if (el.querySelector('p,div')) {
        const style = getComputedStyle(el);
        if (!['block', 'inline-block', 'flow-root'].includes(style.display) || style.columnCount !== 'auto' ||
            style.columnWidth !== 'auto' || !Array.from(el.childNodes).every(node => node.matches?.('p,div'))) {
          throw new Error(unavailable);
        }
        value = Array.from(el.children, lineText).join('\n');
      } else {
        value = lineText(el);
      }
    } else {
      value = el.value;
    }
    if (value.length > limit) throw new Error(oversized);
    return value;
  }

  async function run(el, { isCurrent = () => true, confirmPage } = {}) {
    const target = targetKind(el);
    const rich = target === 'Contenteditable';
    const expected = el instanceof HTMLInputElement ? sample.replace('\n', ' ') : sample;
    async function samePage() {
      try { return await confirmPage(); }
      catch { return false; } // The parent document may have navigated away.
    }
    function check() {
      if (!isCurrent()) throw new Error(interrupted);
      checkTarget(el, target);
      if (document.activeElement !== el) throw new Error(interrupted);
      if (rich) {
        const selection = document.getSelection();
        if (selection.rangeCount !== 1 || !selection.isCollapsed ||
            !el.contains(selection.anchorNode) || !el.contains(selection.focusNode)) throw new Error(interrupted);
      } else if (el.selectionStart !== el.selectionEnd) throw new Error(interrupted);
    }
    function keyEvent(type, character) {
      const letter = /^[a-z]$/i.test(character);
      const code = letter ? 'Key' + character.toUpperCase() : character === ' ' ? 'Space' : '';
      const keyCode = type === 'keypress' ? character.codePointAt(0) :
        code ? character.toUpperCase().charCodeAt(0) : 0;
      return new KeyboardEvent(type, {
        key: character, code, keyCode, which: keyCode, charCode: type === 'keypress' ? keyCode : 0,
        shiftKey: /^[A-Z]$/.test(character), bubbles: true, composed: true, cancelable: true
      });
    }

    for (const [index, character] of Array.from(expected).entries()) {
      if (confirmPage && !await samePage()) throw new Error(interrupted);
      check();
      const before = read(el, rich);
      if (index === 0 && (before || (rich && el.textContent.length))) {
        throw new Error('The field must be empty. Choose a spare field for the sample.');
      }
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
        return allowed && !sawInput && read(el, rich) === before;
      }
      el.addEventListener('input', recordInput, true);
      try {
        const attemptEdit = newline || (await dispatch(keyEvent('keydown', character)) &&
          await dispatch(keyEvent('keypress', character)));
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
          if (!inserted && !sawInput && read(el, rich) === before) {
            throw new Error('The browser could not insert the sample in this field. Check incomplete.');
          }
        }
        check();
        if (!newline) el.dispatchEvent(keyEvent('keyup', character));
        check();
      } finally {
        el.removeEventListener('input', recordInput, true);
      }
      await wait(0);
    }
    await wait(settledAfterMs);
    if (confirmPage && !await samePage()) throw new Error(interrupted);
    check();
    return { expected, actual: read(el, rich), target };
  }
  return { run };
})();
