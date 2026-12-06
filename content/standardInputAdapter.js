/**
 * Standard Input Adapter
 * 
 * 处理标准的 HTML input/textarea/contenteditable 元素。
 */

class StandardInputAdapter extends InputAdapter {
  constructor(acceptsTarget) {
    super();
    this.acceptsTarget = acceptsTarget;
  }

  /**
   * 检测是否为标准输入环境
   */
  static detect() {
    // 标准适配器作为默认适配器，总是返回 true
    return true;
  }

  /**
   * 获取标准输入目标
   */
  async getTarget(useActiveElement = true) {
    let targetElement = null;

    if (useActiveElement && targetTracker.element && !targetTracker.getTarget()) {
      return { element: null, error: 'The selected input is no longer editable. Click another input and try again.' };
    }

    if (useActiveElement) {
      // A focused form control we can't type into (date, select, checkbox…)
      // must never send the text to a different, previously used field.
      // Focus inside Paste Typer's own panel is never the target: use the
      // field the panel was opened for.
      let focused = targetTracker.activeElement();
      if (targetTracker.isOwnUI(focused)) focused = null;
      if (focused?.matches?.('input, textarea, select') && !this._isEditableElement(focused)) {
        return { element: null, error: "Paste Typer can't type into this kind of field. Click a text field and try again." };
      }
      targetElement = targetTracker.getTarget() || focused;
      
      if (this._isEditableElement(targetElement)) {
        return { element: targetElement };
      }
    }

    targetElement = this._findBestEditableElement();

    if (!targetElement) {
      return {
        element: null,
        error: 'No editable field found. Click a text field and try again.'
      };
    }

    return { element: targetElement };
  }

  async focus(element) {
    targetTracker.restore(element);
    await this._sleep(50);
  }

  /**
   * 清空目标元素。覆写基类，用原生 setter 写入以兼容 React/Vue（基类直接
   * element.value='' 会绕过框架的 _valueTracker）。
   */
  async clear(element) {
    if (!element) return;
    if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
      this._setNativeValue(element, '');
      element.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (element.contentEditable === 'true' || element.isContentEditable) {
      element.textContent = '';
    }
  }

  /**
   * 在标准元素中输入单个字符
   */
  async typeCharacter(element, char) {
    // Split fields (phone 3-3-4, date 2-2-4) move focus to their next box
    // once one is full. Keep typing in that box, never anywhere else.
    if (this.split?.origin !== element) this.split = { origin: element, box: element };
    return this._edit(this.split.box, char);
  }

  async simulateBackspace(element) {
    return this._edit(this.split?.origin === element ? this.split.box : element, '', true);
  }

  // The page moved focus from this full box to the next box of the same split
  // field (phone 3-3-4, date 2-2-4, card 4-4-4-4) under the same parent, with
  // nothing but separators between them. A longer field is a field of its own:
  // text that overflows it stops there, never in the next field.
  _nextBox(field) {
    if (!this._isSplitBox(field) || field.value.length < field.maxLength) return null;
    let next = field.nextSibling;
    const separator = /^[\s/().\-–—]*$/;
    while (next && next.nodeName !== 'INPUT') {
      // Text and simple punctuation spans separate boxes. Labels, links,
      // headings and other controls start a different field, even if short.
      if (next.nodeType !== Node.COMMENT_NODE && (next.nodeType === Node.TEXT_NODE
        ? !separator.test(next.textContent)
        : next.nodeName !== 'SPAN' || next.children.length ||
          next.matches('[tabindex], [role], [contenteditable]') || !separator.test(next.textContent))) return null;
      next = next.nextSibling;
    }
    return this._isSplitBox(next) && next.type === field.type && next === targetTracker.activeElement() &&
      this._isEditableElement(next) ? next : null;
  }

  // One box of a split field: a short input holding a few characters.
  _isSplitBox(input) {
    return input?.tagName === 'INPUT' && input.maxLength > 0 && input.maxLength <= 4;
  }

  // Keep page-owned edits and our fallback in one sequence. A canceled hook,
  // moved caret or protected target must never be followed by a forced edit.
  async _edit(element, char, deleting = false) {
    const mismatch = () => ({ success: false, error: deleting
      ? 'The page changed or rejected backspace. Typing stopped.'
      : 'The page changed or rejected the typed text. Check the input and try again.' });
    const available = () => this._isEditableElement(element) && !element.matches(':disabled') &&
      !element.closest('[inert]') && targetTracker.activeElement() === element;
    const nativeField = element.tagName === 'INPUT' || element.tagName === 'TEXTAREA';
    const full = () => ({ success: false, error: `This field accepts at most ${element.maxLength} characters. Typing stopped.` });
    if (!available()) {
      // A full field that the page left for another field takes no more text.
      // Inside a split field, leaving for anything but the next box is a change.
      return nativeField && !deleting && !this._isSplitBox(element) && element.maxLength >= 0 &&
        element.value.length >= element.maxLength ? full() : mismatch();
    }
    // Notion renders a trailing newline as LF+ZWSP. An explicit source ZWSP
    // there is indistinguishable from its existing holder; never count that
    // unchanged placeholder as a delivered character.
    if (char === '\u200b' && element.closest('[data-content-editable-root="true"]') &&
        element.textContent.endsWith('\n\u200b')) {
      return { success: false, error: 'Notion uses this zero-width character as a line placeholder. Typing stopped before inserting it; enter it directly in Notion.' };
    }
    // Read a rich field once per DOM change. Re-reading a long document for
    // every check would slow typing down.
    const reader = nativeField ? null : this._richReader(element), rich = reader?.read;
    const readValue = () => nativeField ? element.value : rich().text;
    const previousValue = readValue();
    const original = this._editSelection(element, nativeField, rich);
    if (!original) { reader?.stop(); return mismatch(); }
    const markup = nativeField ? null : element.innerHTML;
    const structures = new Set();
    if (!nativeField) {
      for (let node = original.startNode.nodeType === Node.ELEMENT_NODE
        ? original.startNode : original.startNode.parentElement; node && node !== element; node = node.parentElement) {
        if (node.matches('ol, ul, blockquote')) structures.add(node);
      }
    }
    let from = original.start, to = original.end;
    if (deleting) {
      // The Unicode change supplies this helper; the independent adapter also
      // works without it, using the existing UTF-16 deletion convention.
      [from, to] = typeof PTGraphemes !== 'undefined'
        ? PTGraphemes.deletionRange(previousValue, from, to)
        : [from === to ? Math.max(0, from - 1) : from, to];
    }
    // Equal text offsets can sit on different sides of a paragraph or
    // formatting boundary. Keep the actual DOM endpoints unless backspace
    // expands that endpoint to include the preceding grapheme.
    const first = nativeField ? null : from === original.start
      ? { node: original.startNode, offset: original.startOffset } : this._textPoint(element, from, rich());
    const last = nativeField ? null : to === original.end
      ? { node: original.endNode, offset: original.endOffset } : this._textPoint(element, to, rich());
    const shown = nativeField ? char : char.replace(/\u00a0/g, ' ');
    const expectedValue = previousValue.slice(0, from) + shown + previousValue.slice(to);
    const expectedCaret = from + char.length;
    // A field drops keys past its maxlength. Stop instead of overfilling it.
    if (nativeField && !deleting && element.maxLength >= 0 && expectedValue.length > element.maxLength) return full();
    // Native masks may reshape separators and case. Rich text stays exact;
    // only the characters involved in a known typography rule may change.
    const fold = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const normalize = nativeField ? fold : text => text;
    const formattable = !deleting && element.type !== 'password';
    const reformatted = () => {
      if (!formattable || !available()) return false;
      const selected = this._editSelection(element, nativeField, rich), value = readValue();
      if (!selected || selected.start !== selected.end) return false;
      const same = (text, caret) => normalize(text) === normalize(expectedValue) &&
        normalize(text.slice(0, caret)) === normalize(expectedValue.slice(0, expectedCaret));
      if (same(value, selected.start)) return true;
      if (!nativeField) {
        const variants = char === '"' ? [[0, '“'], [0, '”']] : char === "'" ? [[0, '‘'], [0, '’']]
          : char === '-' && previousValue.slice(0, from).endsWith('-') ? [[1, '—']]
          : char === '.' && previousValue.slice(0, from).endsWith('..') ? [[2, '…']] : [];
        for (const [consumed, insert] of variants) {
          const at = from - consumed;
          if (value === previousValue.slice(0, at) + insert + previousValue.slice(to) &&
              selected.start === at + insert.length) return true;
        }
      }
      // A trailing space can consume a Markdown marker by creating a list or
      // quote. Account for exactly that marker, only in a new structure.
      const marker = !nativeField && char === ' ' && original.start === original.end
        ? this._newMarkdownMarker(element, structures, expectedValue, expectedCaret, rich) : null;
      if (!marker) return false;
      const restored = value.slice(0, marker.at) + marker.text + value.slice(marker.at);
      const caret = selected.start + (selected.start >= marker.at ? marker.text.length : 0);
      if (same(restored, caret)) return true;
      // tiptap adds an empty paragraph after creating a list, sometimes reusing
      // the old paragraph node. Account for exactly its extra placeholder break.
      const trailing = marker.container.nextElementSibling;
      return marker.container.parentElement === element && trailing === element.lastElementChild &&
        trailing?.nodeName === 'P' && trailing.childNodes.length === 1 &&
        trailing.firstChild.matches?.('br.ProseMirror-trailingBreak') && value.endsWith('\n') &&
        selected.start < value.length && same(restored.slice(0, -1), caret);
    };
    // Only a form field's mask may drop a separator. A rich editor that drops
    // a space or newline would merge words or lines, so that stops typing.
    const droppedSeparator = nativeField && formattable && fold(char) === '';
    // ProseMirror (tiptap, Confluence) takes a new line only from a key.
    // Many chat boxes built on it send on plain Enter, so a newline is always
    // Shift+Enter: a line break inside the same paragraph or list item.
    const lineBreak = char === '\n' && !nativeField &&
      !!element.closest('.ProseMirror, [data-content-editable-root="true"]');
    const keyInfo = deleting ? { code: 'Backspace', keyCode: 8, charCode: 8 } : this._getKeyInfo(char);
    const keyboard = type => new KeyboardEvent(type, {
      key: deleting ? 'Backspace' : lineBreak ? 'Enter' : char, code: keyInfo.code,
      keyCode: type === 'keypress' ? keyInfo.charCode : keyInfo.keyCode,
      which: type === 'keypress' ? keyInfo.charCode : keyInfo.keyCode,
      shiftKey: lineBreak, bubbles: true, cancelable: true
    });
    let sawInput = false, mutated = false, keydownSent = false, succeeded = false, canceledInput = false, noLineBreak = false;
    const observeInput = () => { sawInput = true; };
    const observer = nativeField ? null : new MutationObserver(() => { mutated = true; });
    observer?.observe(element, { childList: true, characterData: true, attributes: true, subtree: true });
    element.addEventListener('input', observeInput, true);
    const atExpectedCaret = selected => selected && selected.start === expectedCaret && selected.end === expectedCaret;
    // A box that the page left for its next box once full kept the text.
    const advanced = () => nativeField && formattable && this._isEditableElement(element) && (readValue() === expectedValue ||
      fold(readValue()) === fold(expectedValue)) && !!this._nextBox(element);
    // A field the page left once this character filled it kept the text. The
    // next character then reports that the field is full.
    const filled = () => nativeField && this._isEditableElement(element) && !this._isSplitBox(element) && element.maxLength > 0 &&
      targetTracker.activeElement() !== element && readValue() === expectedValue &&
      expectedValue.length === element.maxLength;
    const accepted = () => (available() && readValue() === expectedValue &&
      atExpectedCaret(this._editSelection(element, nativeField, rich))) || reformatted() || advanced() || filled();
    const sameRange = selected => selected && selected.start === original.start && selected.end === original.end &&
      (nativeField ? selected.direction === original.direction :
        selected.startNode === original.startNode && selected.startOffset === original.startOffset &&
        selected.endNode === original.endNode && selected.endOffset === original.endOffset);
    const inspect = () => {
      // A canceled page-owned key/beforeinput may both insert the character
      // and advance focus. Confirm its text and destination before rejecting it.
      if (advanced() || filled()) return 'handled';
      if (!available()) return 'changed';
      const selected = this._editSelection(element, nativeField, rich);
      const changedEdit = expectedValue !== previousValue || original.start !== original.end ||
        expectedCaret !== original.start || sawInput;
      if (changedEdit && readValue() === expectedValue && atExpectedCaret(selected)) return 'handled';
      if (readValue() !== previousValue && reformatted()) return 'handled';
      if (readValue() === previousValue && sameRange(selected) && !sawInput &&
          (nativeField || element.innerHTML === markup && !mutated && !observer.takeRecords().length)) return 'unchanged';
      return 'changed';
    };
    const dispatch = async event => {
      const allowed = element.dispatchEvent(event);
      await Promise.resolve();
      let state = inspect();
      // Editors such as Slate cancel the event, update their model and render
      // the text a moment later. Give them that moment before judging.
      const deferredLineBreak = lineBreak && event.type === 'keydown' &&
        !!element.closest('[data-content-editable-root="true"]');
      for (let waited = 0; (!allowed || deferredLineBreak) && state === 'unchanged' && waited < 100; waited += 10) {
        await this._sleep(10);
        state = inspect();
      }
      // A hook can implement a literal edit and cancel the browser default.
      // It owns that attempt, including the input event it already emitted.
      if (state === 'handled') { canceledInput = !allowed; return true; }
      // A field that cancels a separator key ('-', ' ', '/') drops it for a
      // person too. Letters and digits are never silently dropped.
      if (!allowed && state === 'unchanged' && droppedSeparator) return true;
      if (!allowed || state !== 'unchanged') throw new Error('Input intercepted');
      return false;
    };
    try {
      keydownSent = true;
      // Without a Shift+Enter binding there is no line break to type. Stop
      // with a clear reason; never fall back to plain Enter.
      let handled = await dispatch(keyboard('keydown'));
      if (lineBreak && !handled) { noLineBreak = true; throw new Error('No line break key'); }
      if (!handled && !deleting) handled = await dispatch(keyboard('keypress'));
      // Chrome sends textInput next. React's onBeforeInput, which Draft.js
      // uses to insert text, listens only to this event.
      if (!handled && !deleting && typeof TextEvent !== 'undefined') {
        const textInput = document.createEvent('TextEvent');
        textInput.initTextEvent('textInput', true, true, window, char);
        handled = await dispatch(textInput);
      }
      // Rich editors such as CKEditor 5 apply the edit at the event's target
      // range, as they would for a real key press.
      if (!handled) handled = await dispatch(new InputEvent('beforeinput', {
        data: deleting ? null : char, inputType: deleting ? 'deleteContentBackward' : 'insertText',
        bubbles: true, cancelable: true, targetRanges: nativeField ? [] : [new StaticRange({
          startContainer: first.node, startOffset: first.offset, endContainer: last.node, endOffset: last.offset })]
      }));
      if (!handled) {
        if (inspect() !== 'unchanged') throw new Error('Input target changed');
        if (nativeField) {
          this._setNativeValue(element, expectedValue);
          if (original.hasSelection) element.setSelectionRange(expectedCaret, expectedCaret);
        } else {
          const range = document.createRange();
          // Where whitespace collapses, a "\n" character shows as a space.
          // Chrome types a line break there as <br>, and so does this.
          const breakLine = char === '\n' && !this._keepsNewlines(first.node, element);
          if (!breakLine && first.node === last.node && first.node.nodeType === Node.TEXT_NODE) {
            // Edit the existing text like native typing does. Editors such as
            // Lexical remove text nodes they did not create.
            first.node.replaceData(first.offset, last.offset - first.offset, char);
            range.setStart(first.node, first.offset + char.length);
          } else {
            range.setStart(first.node, first.offset); range.setEnd(last.node, last.offset);
            range.deleteContents();
            if (breakLine) {
              const br = document.createElement('br'); range.insertNode(br);
              // A break that ends its block needs a second <br> to show the new line.
              if (this._holdsLineOpen(br, element)) br.after(document.createElement('br'));
              range.setStartAfter(br);
            } else if (!deleting) {
              // Typed text replaces the <br> that held an empty line open.
              const after = range.startContainer.nodeType === Node.TEXT_NODE
                ? (range.startOffset === range.startContainer.length ? range.startContainer.nextSibling : null)
                : range.startContainer.childNodes[range.startOffset];
              const holder = after?.nodeName === 'BR' && this._holdsLineOpen(after, element) ? after : null;
              // Leave the caret inside the new text, where Quill keeps it.
              const node = document.createTextNode(char); range.insertNode(node); range.setStart(node, node.length);
              holder?.remove();
            }
          }
          range.collapse(true);
          targetTracker.select(range);
        }
      }
      // Browsers fire no input after a canceled key or beforeinput. Editors
      // that applied the edit there (Lexical, Draft.js) would apply it again.
      if (!sawInput && !canceledInput) element.dispatchEvent(new InputEvent('input', {
        data: deleting ? null : char, inputType: deleting ? 'deleteContentBackward' : 'insertText', bubbles: true
      }));
      await Promise.resolve();
      succeeded = accepted();
      // Slate removes its previous trailing-newline holder on React's next
      // render task. Wait for the exact text/caret, never fold the extra line.
      if (!nativeField && element.closest('[data-slate-editor="true"]')) {
        for (let waited = 0; !succeeded && available() && waited < 100; waited += 10) {
          await this._sleep(10);
          succeeded = accepted();
        }
      }
    } catch {
      // No retry: an intercepted or partly accepted edit may already be visible.
      noLineBreak = lineBreak && available() && readValue() === previousValue &&
        sameRange(this._editSelection(element, nativeField, rich));
    } finally {
      if (keydownSent) { element.dispatchEvent(keyboard('keyup')); await Promise.resolve(); }
      observer?.disconnect();
      element.removeEventListener('input', observeInput, true);
    }
    let done = false;
    try { done = succeeded && accepted(); } finally { reader?.stop(); }
    if (done) {
      // Capture only focus advance caused by this edit (including keyup).
      // Looking again on the next keystroke could follow a user's later click.
      if (nativeField && !deleting && this.split?.box === element) {
        this.split.box = this._nextBox(element) || element;
      }
      return { success: true };
    }
    return noLineBreak ? { success: false, error: "This editor doesn't accept Shift+Enter for a new line. Typing stopped before the line break." }
      : mismatch();
  }

  _editSelection(element, nativeField, rich = () => this._richText(element)) {
    if (nativeField) {
      const hasSelection = typeof element.selectionStart === 'number';
      return { hasSelection, start: hasSelection ? element.selectionStart : element.value.length,
        end: hasSelection ? element.selectionEnd : element.value.length, direction: element.selectionDirection };
    }
    const range = targetTracker.selectionRange(element);
    if (!range) return null;
    if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) return null;
    const { offset } = rich();
    const start = offset(range.startContainer, range.startOffset), end = offset(range.endContainer, range.endOffset);
    if (start == null || end == null) return null;
    return { start, end, startNode: range.startContainer, startOffset: range.startOffset,
      endNode: range.endContainer, endOffset: range.endOffset };
  }

  // A reader that keeps one _richText result until the field's DOM changes.
  _richReader(element) {
    let snapshot = null;
    const watcher = new MutationObserver(() => { snapshot = null; });
    watcher.observe(element, { childList: true, characterData: true, attributes: true, subtree: true });
    return {
      read: () => {
        if (watcher.takeRecords().length) snapshot = null;
        return snapshot || (snapshot = this._richText(element));
      },
      stop: () => watcher.disconnect()
    };
  }

  _isBlock(node) {
    return /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TR|UL)$/.test(node.nodeName);
  }

  // A <br> followed by nothing else in its block keeps an empty line open.
  _holdsLineOpen(br, element) {
    for (let node = br; node !== element; node = node.parentNode) {
      if (node !== br && this._isBlock(node)) return true;
      for (let next = node.nextSibling; next; next = next.nextSibling) {
        if (this._isBlock(next)) return true;
        if (next.nodeType === Node.TEXT_NODE ? next.data : next.nodeType === Node.ELEMENT_NODE &&
            (next.nodeName === 'BR' || next.textContent || next.querySelector('br'))) return false;
      }
    }
    return true;
  }

  // Whether newline characters show as line breaks at this point.
  _keepsNewlines(node, element) {
    if (element.contentEditable === 'plaintext-only') return true;
    const style = getComputedStyle(node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement || element);
    return style.whiteSpaceCollapse ? /^(preserve|preserve-breaks|break-spaces)$/.test(style.whiteSpaceCollapse)
      : /^(pre|pre-wrap|pre-line|break-spaces)$/.test(style.whiteSpace);
  }

  // Read a rich field the way a person sees it: paragraphs and <br> are line
  // breaks, except a trailing <br> that only holds a line open, and editors'
  // no-break spaces are spaces. Also maps DOM points to offsets in that text
  // (offset), and lists the runs that map offsets back to DOM points.
  _richText(element) {
    let text = '', pending = false, used = false;
    const slate = !!element.closest('[data-slate-editor="true"]');
    const notionLeaf = element.matches('[data-content-editable-leaf="true"]') &&
      !!element.closest('[data-content-editable-root="true"]');
    // Text offset of each text node, and of each child boundary of an element.
    const runs = [], texts = new Map(), boundaries = new Map();
    const here = () => text.length + (pending ? 1 : 0);
    const emit = (node, data) => {
      if (pending) text += '\n';
      pending = false; used = true;
      runs.push({ node, start: text.length, length: data.length });
      text += data.replace(/\u00a0/g, ' ');
    };
    const boundary = () => { pending = pending || used; used = false; };
    const visit = parent => {
      const marks = [];
      boundaries.set(parent, marks);
      parent.childNodes.forEach((node, index) => {
        marks[index] = here();
        if (node.nodeType === Node.TEXT_NODE) {
          // Slate adds one extra LF to a trailing text newline so the empty
          // line stays visible. That holder is not part of its document text.
          let data = slate && node.parentElement?.matches('[data-slate-string]') &&
            node === node.parentNode.lastChild && node.data.endsWith('\n\n') ? node.data.slice(0, -1) : node.data;
          // Notion keeps a zero-width holder after a trailing literal newline
          // in the same text node. It is a caret placeholder, not source text.
          if (notionLeaf && data.endsWith('\n\u200b')) {
            let tail = node;
            while (tail !== element && !tail.nextSibling) tail = tail.parentNode;
            if (tail === element) data = data.slice(0, -1);
          }
          // Zero-width characters that editors (Slate) keep in empty lines
          // are not text a person sees.
          const visible = !/^[​﻿]*$/.test(data);
          if (visible) emit(node, data);
          texts.set(node, { start: visible ? runs[runs.length - 1].start : here(), visible, length: data.length });
        } else if (node.nodeName === 'BR') {
          if (!this._holdsLineOpen(node, element)) emit(node, '\n');
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          const isBlock = this._isBlock(node), before = runs.length;
          if (isBlock) boundary();
          visit(node);
          if (isBlock) { if (runs.length === before) emit(node, ''); boundary(); }
        }
      });
      marks[parent.childNodes.length] = here();
    };
    visit(element);
    const offset = (node, at) => {
      const run = texts.get(node);
      if (run) return run.start + (run.visible ? Math.min(at, run.length) : 0);
      return boundaries.get(node)?.[at] ?? null;
    };
    return { text, runs, offset };
  }

  // Only a marker at the start of this line can become structural content.
  // Remember ancestors before dispatch: editor redraws can detach that node.
  _newMarkdownMarker(element, before, expected, caret, rich) {
    const match = /(?:^|\n)([*+-]|>|\d+\.) $/.exec(expected.slice(0, caret));
    if (!match) return null;
    const marker = match[1], ordered = /^\d/.test(marker);
    const node = targetTracker.selectionRange(element)?.startContainer;
    const point = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    const current = point?.closest(marker === '>' ? 'blockquote' : ordered ? 'ol > li' : 'ul > li');
    if (!current || !element.contains(current)) return null;
    const container = marker === '>' ? current : current.parentElement;
    if (before.has(container)) return null;
    if (ordered && container.start + Array.prototype.indexOf.call(container.children, current) !== Number.parseInt(marker, 10)) return null;
    const text = marker + ' ', at = rich().offset(current, 0);
    return at === caret - text.length ? { text, at, container } : null;
  }

  // Map text offsets back into the existing DOM without flattening its markup.
  _textPoint(element, offset, snapshot = this._richText(element)) {
    for (const { node, start, length } of snapshot.runs) {
      if (offset < start || offset > start + length) continue;
      if (node.nodeType === Node.TEXT_NODE) return { node, offset: offset - start };
      if (node.nodeName !== 'BR') return { node, offset: 0 };
      const parent = node.parentNode;
      return { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, node) + offset - start };
    }
    return { node: element, offset: element.childNodes.length };
  }

  /**
   * 通过原型上的原生 value setter 写入值。
   *
   * React/Vue 会在 input 实例上覆写 value setter 并用 _valueTracker 跟踪值。
   * 直接 `element.value =` 会绕过框架跟踪器，导致 onChange 不触发、状态不同步。
   * 调用原生原型 setter 可让跟踪器在随后的 input 事件中检测到变化。
   */
  _setNativeValue(element, value) {
    const proto = element.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && descriptor.set) {
      descriptor.set.call(element, value);
    } else {
      element.value = value;
    }
  }

  /**
   * 检查元素是否可编辑
   */
  _isEditableElement(element) {
    return targetTracker.isEditable(element) && (!this.acceptsTarget || this.acceptsTarget(element));
  }

  /**
   * 查找最佳可编辑元素
   */
  _findBestEditableElement() {
    const inputs = document.querySelectorAll('input, textarea');
    for (const input of inputs) {
      const rect = input.getBoundingClientRect();
      if (this._isEditableElement(input) && rect.width > 0 && rect.height > 0) {
        return input;
      }
    }

    const editables = document.querySelectorAll('[contenteditable="true"]');
    for (const editable of editables) {
      if (editable !== document.body && this._isEditableElement(editable)) {
        return editable;
      }
    }

    return null;
  }

  /**
   * 获取字符的按键信息：DOM `code`、传统 `keyCode`（虚拟键码）与 `charCode`。
   * keyCode 用于 keydown/keyup，charCode 用于 keypress。
   */
  _getKeyInfo(char) {
    const charCode = char.length ? char.codePointAt(0) : 32;

    // 特殊键
    if (char === ' ' || char.length === 0) return { code: 'Space', keyCode: 32, charCode: 32 };
    if (char === '\n' || char === '\r') return { code: 'Enter', keyCode: 13, charCode: 13 };
    if (char === '\t') return { code: 'Tab', keyCode: 9, charCode: 9 };

    // 字母
    if (/^[a-zA-Z]$/.test(char)) {
      const upper = char.toUpperCase();
      return { code: `Key${upper}`, keyCode: upper.charCodeAt(0), charCode };
    }

    // 数字
    if (/^[0-9]$/.test(char)) {
      return { code: `Digit${char}`, keyCode: char.charCodeAt(0), charCode };
    }

    // 常见标点，映射到对应的物理键 code 与传统 keyCode
    const punct = {
      ';': { code: 'Semicolon', keyCode: 186 }, ':': { code: 'Semicolon', keyCode: 186 },
      '=': { code: 'Equal', keyCode: 187 }, '+': { code: 'Equal', keyCode: 187 },
      ',': { code: 'Comma', keyCode: 188 }, '<': { code: 'Comma', keyCode: 188 },
      '-': { code: 'Minus', keyCode: 189 }, '_': { code: 'Minus', keyCode: 189 },
      '.': { code: 'Period', keyCode: 190 }, '>': { code: 'Period', keyCode: 190 },
      '/': { code: 'Slash', keyCode: 191 }, '?': { code: 'Slash', keyCode: 191 },
      '`': { code: 'Backquote', keyCode: 192 }, '~': { code: 'Backquote', keyCode: 192 },
      '[': { code: 'BracketLeft', keyCode: 219 }, '{': { code: 'BracketLeft', keyCode: 219 },
      '\\': { code: 'Backslash', keyCode: 220 }, '|': { code: 'Backslash', keyCode: 220 },
      ']': { code: 'BracketRight', keyCode: 221 }, '}': { code: 'BracketRight', keyCode: 221 },
      "'": { code: 'Quote', keyCode: 222 }, '"': { code: 'Quote', keyCode: 222 },
      ')': { code: 'Digit0', keyCode: 48 }, '!': { code: 'Digit1', keyCode: 49 },
      '@': { code: 'Digit2', keyCode: 50 }, '#': { code: 'Digit3', keyCode: 51 },
      '$': { code: 'Digit4', keyCode: 52 }, '%': { code: 'Digit5', keyCode: 53 },
      '^': { code: 'Digit6', keyCode: 54 }, '&': { code: 'Digit7', keyCode: 55 },
      '*': { code: 'Digit8', keyCode: 56 }, '(': { code: 'Digit9', keyCode: 57 }
    };
    if (punct[char]) {
      return { code: punct[char].code, keyCode: punct[char].keyCode, charCode };
    }

    // 其他（含 Unicode）：无物理键 code，keyCode 退回到码点
    return { code: 'Unidentified', keyCode: charCode, charCode };
  }
}
