// Ace and CodeMirror 5 own their document and read keys from a hidden
// textarea. Edit through the selected editor's own API, in the page's world,
// so code stays literal: no auto-indent or paired characters.
class CodeEditorAdapter extends InputAdapter {
  static detect(element) {
    if (element?.tagName !== 'TEXTAREA') return false;
    return element.classList.contains('ace_text-input') ? !!element.closest('.ace_editor') : !!element.closest('.CodeMirror');
  }

  async getTarget() {
    const element = targetTracker.getTarget();
    return CodeEditorAdapter.detect(element) ? { element }
      : { element: null, error: 'Click inside the code editor, then try again.' };
  }

  async focus(element) {
    const result = await this._request(element, 'focus');
    if (!result?.success) throw new Error(result?.error || 'Cannot focus the selected code editor.');
  }

  async typeCharacter(element, char) {
    return this._request(element, 'type', char);
  }

  async simulateBackspace(element) {
    return this._request(element, 'backspace');
  }

  async reset(element) {
    const result = await this._request(element, 'clear');
    if (!result?.success) throw new Error(result?.error || 'Cannot clear the selected code editor.');
  }

  async clear(element) {
    await this.reset(element);
  }

  async _request(element, operation, text) {
    if (!element?.isConnected) return { success: false, error: 'The selected code editor was removed.' };
    const token = crypto.randomUUID();
    element.setAttribute('data-paste-typer-target', token);
    // An editor inside web components: mark each shadow host on the way down,
    // so the page-side bridge can follow them to this textarea.
    const hosts = [];
    for (let root = element.getRootNode(); root?.host; root = root.host.getRootNode()) hosts.push(root.host);
    hosts.forEach(host => host.setAttribute('data-paste-typer-host', token));
    try {
      return await chrome.runtime.sendMessage({ action: 'ptCodeEditorInput', token, operation,
        ...(operation === 'type' ? { text } : {}) }) ||
        { success: false, error: 'The selected code editor did not accept the input request.' };
    } finally {
      if (element.getAttribute('data-paste-typer-target') === token) element.removeAttribute('data-paste-typer-target');
      hosts.forEach(host => { if (host.getAttribute('data-paste-typer-host') === token) host.removeAttribute('data-paste-typer-host'); });
    }
  }
}
