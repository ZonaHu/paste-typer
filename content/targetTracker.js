// Remember page targets, never the controls hosted in our Shadow DOM.
class TargetTracker {
  constructor() {
    this.element = null;
    this.selection = null;
    this.changedAt = 0;
    // Events from shadow roots reach the document retargeted to the host. A
    // closed root hides even the event path, so look for its focused field.
    const target = event => this._focusedWithin(event.composedPath?.()[0] || event.target);
    document.addEventListener('focusin', e => this.capture(target(e)), true);
    document.addEventListener('focusout', e => this.capture(target(e)), true);
    document.addEventListener('selectionchange', () => {
      this.capture(this.activeElement(), document.hasFocus?.() === false);
    });
    document.addEventListener('keyup', () => {
      this.capture(this.activeElement(), document.hasFocus?.() === false);
    }, true);
    document.addEventListener('pointerup', e => this.capture(target(e)), true);
    this.capture(this.activeElement());
  }

  // The focused element, including one inside open or closed shadow roots.
  activeElement() {
    return this._focusedWithin(document.activeElement);
  }

  // The selected range in a field, also inside shadow roots, where the
  // document's selection reports only the outermost host. Composed ranges keep
  // the exact caret; a shadow root's own selection moves a caret that follows
  // a trailing space to before it. Set the caret with select().
  selectionRange(element) {
    const selection = window.getSelection(), roots = [];
    for (let root = element?.getRootNode?.(); root?.host; root = root.host.getRootNode()) roots.push(root);
    if (!roots.length) return selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (selection?.getComposedRanges) {
      try { return selection.getComposedRanges({ shadowRoots: roots })[0] || null; }
      catch { return selection.getComposedRanges(...roots)[0] || null; }
    }
    const inner = roots[0].getSelection?.();
    return inner?.rangeCount ? inner.getRangeAt(0) : null;
  }

  select(range) {
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  // Content scripts may open closed shadow roots without extra permissions.
  _focusedWithin(node) {
    const shadow = host => host.shadowRoot || globalThis.chrome?.dom?.openOrClosedShadowRoot?.(host);
    for (let root; node && (root = shadow(node))?.activeElement;) node = root.activeElement;
    // Notion focuses a page-sized editing root, while its selection lives in
    // a nested leaf. Only that leaf is the field: the root also contains page
    // controls, the title and unrelated blocks, which can change during input.
    if (node?.matches?.('[data-content-editable-root="true"]')) {
      const range = this.selectionRange(node);
      const leafAt = point => (point?.nodeType === 1 ? point : point?.parentElement)
        ?.closest('[data-content-editable-leaf="true"]');
      const leaf = leafAt(range?.startContainer);
      if (leaf && node.contains(leaf) && leaf === leafAt(range.endContainer) && leaf.isContentEditable) return leaf;
    }
    return node;
  }

  // closest() that continues from a shadow root to its host.
  _closest(element, selector) {
    for (let node = element; node; node = node.getRootNode?.().host) {
      const match = node.closest(selector);
      if (match) return match;
    }
    return null;
  }

  // Paste Typer's own floating panel.
  isOwnUI(element) {
    return !!element && !!this._closest(element, '#paste-typer-floating-ui');
  }

  isEditable(element) {
    if (!element || !element.isConnected || this.isOwnUI(element) ||
        this._closest(element, '[inert]') || element.matches(':disabled')) return false;
    const native = element.tagName === 'INPUT' || element.tagName === 'TEXTAREA';
    if (native ? element.readOnly || !['text', 'email', 'password', 'search', 'url', 'tel', 'number', 'textarea', ''].includes(element.type)
        : !element.isContentEditable) return false;
    // Terminals and code editors take keys through a transparent, zero-size
    // textarea. What a person sees and clicks is the editor around it.
    const surface = element.tagName === 'TEXTAREA' && element.closest('.xterm, .ace_editor') || element;
    const rect = surface.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(surface);
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    for (let current = surface; current; current = current.parentElement || current.parentNode?.host) {
      const computed = getComputedStyle(current);
      if (computed.display === 'none' || computed.contentVisibility === 'hidden' || Number(computed.opacity) === 0) return false;
    }
    return true;
  }

  capture(element, selectionOnly = false) {
    element = this._focusedWithin(element);
    if (this.isOwnUI(element)) return;
    // Popup typing still updates the selected editor's native caret while its
    // document is blurred. Preserve it without changing which frame was chosen.
    if (selectionOnly && element !== this.element) return;
    const editable = this.isEditable(element);
    // An unsupported page control is still the user's latest selection. Keep
    // it as invalid so panel focus and frame routing cannot revive an old editor.
    if (!editable && !['INPUT', 'TEXTAREA', 'SELECT'].includes(element?.tagName)) return;
    this.element = element;
    if (!selectionOnly) this.changedAt = Date.now();
    this.selection = null;
    if (!editable) return;
    if (typeof element.selectionStart === 'number') {
      this.selection = { start: element.selectionStart, end: element.selectionEnd,
        direction: element.selectionDirection };
    } else {
      const range = this.selectionRange(element);
      this.selection = null;
      if (range && element.contains(range.startContainer) && element.contains(range.endContainer)) {
        this.selection = document.createRange();
        this.selection.setStart(range.startContainer, range.startOffset);
        this.selection.setEnd(range.endContainer, range.endOffset);
      }
    }
  }

  getTarget() {
    return this.isEditable(this.element) ? this.element : null;
  }

  isField(element) {
    if (!this.isEditable(element) || element === document.body ||
        element.matches('[data-content-editable-root="true"]')) return false;
    // A nested editable usually shares its editing host. Notion leaves are separate fields.
    return ['INPUT', 'TEXTAREA'].includes(element.tagName) ||
      !element.parentElement?.isContentEditable || element.matches('[data-content-editable-leaf="true"]');
  }

  fields() {
    return Array.from(document.querySelectorAll('input, textarea, [contenteditable]'))
      .filter(element => this.isField(element));
  }

  fallback() {
    const fields = this.fields();
    // A single split-code widget may have several boxes. Never guess between widgets.
    if (fields.length > 1) {
      const boxes = SplitCodeInputAdapter.groupFor(fields[0]);
      if (boxes.length !== fields.length || !boxes.every((box, i) => box === fields[i])) {
        return { count: fields.length };
      }
    }
    return { count: fields.length ? 1 : 0, element: fields[0] };
  }

  restore(element) {
    const saved = element === this.element ? this.selection : null;
    element.focus({ preventScroll: true });
    if (!saved) return;
    if (typeof saved.start === 'number') {
      element.setSelectionRange(saved.start, saved.end, saved.direction);
    } else if (saved.startContainer.isConnected && saved.endContainer.isConnected) {
      this.select(saved);
    }
  }
}

const targetTracker = new TargetTracker();
