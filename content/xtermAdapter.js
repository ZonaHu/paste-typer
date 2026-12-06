// xterm.js terminals read keys from a hidden textarea and send them to a
// program on the other side. The page keeps no document to check, so typing
// sends each key the way a keyboard does and reports delivery as unverified.
class XtermAdapter extends InputAdapter {
  static detect(element) {
    return element?.tagName === 'TEXTAREA' && element.classList.contains('xterm-helper-textarea') &&
      !!element.closest('.xterm');
  }

  async getTarget() {
    const element = targetTracker.getTarget();
    return XtermAdapter.detect(element) ? { element }
      : { element: null, error: 'Click inside the terminal, then try again.' };
  }

  async focus(element) {
    if (!targetTracker.isEditable(element)) throw new Error('The selected terminal is no longer available.');
    element.focus({ preventScroll: true });
  }

  async reset() {
    throw new Error('Clear is unavailable in terminals. Delete the text in the terminal instead.');
  }

  async clear(element) {
    await this.reset(element);
  }

  async typeCharacter(element, char) {
    return this._press(element, char);
  }

  async simulateBackspace(element) {
    return this._press(element, null);
  }

  _press(element, char) {
    if (!targetTracker.isEditable(element) || targetTracker.activeElement() !== element) {
      return { success: false, error: 'The terminal lost focus. Typing stopped.' };
    }
    const info = char === null ? { code: 'Backspace', keyCode: 8, charCode: 0 }
      : StandardInputAdapter.prototype._getKeyInfo(char);
    const key = char === null ? 'Backspace' : char === '\n' ? 'Enter' : char === '\t' ? 'Tab' : char;
    const keyboard = (type, extra = {}) => new KeyboardEvent(type, {
      key, code: info.code, keyCode: info.keyCode, which: info.keyCode, bubbles: true, cancelable: true, ...extra });
    // xterm sends control keys and most characters from keydown and cancels it.
    if (element.dispatchEvent(keyboard('keydown')) && char !== null && !/^[\n\t]$/.test(char)) {
      // Uppercase letters and space come from keypress. Text no single key
      // code can carry (emoji) comes from the input event, which xterm skips
      // when keypress already sent the key.
      if (char.length === 1) {
        element.dispatchEvent(keyboard('keypress', { keyCode: info.charCode, which: info.charCode, charCode: info.charCode }));
      }
      element.dispatchEvent(new InputEvent('input', { data: char, inputType: 'insertText', bubbles: true }));
    }
    element.dispatchEvent(keyboard('keyup'));
    return { success: true };
  }
}
