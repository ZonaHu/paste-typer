// Ports are addressed by document ID. A refresh or a replaced frame cannot
// silently redirect an edited script into a different document.
class CreatorTarget {
  constructor(tabId, onChange) {
    this.tabId = tabId;
    this.onChange = onChange;
    this.window = chrome.windows.getCurrent();
    this.ports = new Map();
    this.armed = new Set();
    this.generation = 0;
    this.updated = (id, change) => {
      if (id === tabId && (change.status === 'loading' || change.url)) this.lose('The page changed. Pick the field again.');
    };
    this.removed = id => { if (id === tabId) this.lose('The target tab closed.'); };
    chrome.tabs.onUpdated.addListener(this.updated);
    chrome.tabs.onRemoved.addListener(this.removed);
  }

  async focusTarget() {
    const tab = await chrome.tabs.get(this.tabId);
    await chrome.tabs.update(this.tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }

  release() {
    clearInterval(this.heartbeat);
    const lease = this.lease;
    this.lease = null;
    lease?.disconnect();
  }

  finish(error, result) {
    const pending = this.pending;
    this.pending = null;
    this.take = null;
    this.release();
    clearTimeout(this.stopTimer);
    this.resolveStop?.();
    this.resolveStop = this.stopResult = this.stopping = null;
    if (error) pending?.reject(error);
    else pending?.resolve(result);
  }

  lose(message) {
    ++this.generation;
    const hadTarget = this.selected || this.ports.size || this.picking;
    this.selected = null;
    this.picking = false;
    clearTimeout(this.pickTimer);
    this.armed.clear();
    this.finish(new Error(message));
    const ports = [...this.ports.keys()];
    this.ports.clear();
    for (const port of ports) port.disconnect();
    if (hadTarget) this.onChange({ state: 'lost', message });
  }

  async pick() {
    this.lose('Choosing a new field.');
    const generation = this.generation;
    this.picking = true;
    this.pickerFocused = false;
    this.onChange({ state: 'picking' });
    try {
      this.pickTimer = setTimeout(() => this.lose('The page did not start the picker. Open Creator from the target tab again.'), 10000);
      const result = await chrome.runtime.sendMessage({ action: 'ptCreatorFrames', tabId: this.tabId });
      if (!result?.documents?.length) throw new Error(result?.error || 'This page cannot be used by Creator.');
      await Promise.all(result.documents.map(async documentId => {
        try {
          await chrome.scripting.executeScript({ target: { tabId: this.tabId, documentIds: [documentId] },
            files: ['creator/timing.js', 'creator/target.js'] });
          if (generation !== this.generation || this.selected) return;
          const port = chrome.tabs.connect(this.tabId, { name: 'pt-creator', documentId });
          this.ports.set(port, documentId);
          port.onMessage.addListener(message => this.receive(port, message));
          port.onDisconnect.addListener(() => {
            void chrome.runtime.lastError;
            if (!this.ports.delete(port)) return;
            this.armed.delete(port);
            if (port === this.selected || !this.ports.size && !this.picking) this.lose('The field disconnected. Pick it again.');
            else this.focusPickerWhenReady();
          });
          port.postMessage({ type: 'pick' });
        } catch { /* A child frame can disappear while the picker opens. */ }
      }));
      if (generation === this.generation && !this.ports.size) throw new Error('No accessible document. Open Creator again from the target site.');
    } catch (error) {
      if (generation === this.generation) this.lose(error.message);
      throw error;
    } finally {
      if (generation === this.generation) {
        this.picking = false;
        this.focusPickerWhenReady();
      }
    }
  }

  focusPickerWhenReady() {
    if (this.picking || this.selected || this.pickerFocused || !this.ports.size ||
        this.armed.size !== this.ports.size) return;
    clearTimeout(this.pickTimer);
    this.pickerFocused = true;
    const generation = this.generation;
    this.focusTarget().catch(error => {
      if (generation === this.generation) this.lose(error.message);
    });
  }

  receive(port, message) {
    if (!this.ports.has(port)) return;
    if (message.type === 'armed') {
      this.armed.add(port);
      this.focusPickerWhenReady();
      return;
    }
    if (message.type === 'selected' && !this.selected) {
      clearTimeout(this.pickTimer);
      this.selected = port;
      for (const other of this.ports.keys()) {
        if (other !== port) { this.ports.delete(other); other.disconnect(); }
      }
      this.onChange({ state: 'selected', label: message.label });
      this.window.then(panel => chrome.windows.update(panel.id, { focused: true })).catch(() => {});
      return;
    }
    if (message.type === 'pickCancelled' || message.type === 'lost') {
      this.lose(message.message || 'Pick a field again.');
      return;
    }
    if (port !== this.selected) return;
    if (message.id && message.id !== this.take) return;
    if (message.type === 'ready' && this.pending?.phase === 'prepare') {
      const pending = this.pending;
      this.pending = null;
      pending.resolve();
    } else if (message.type === 'complete' && this.pending?.phase === 'play') {
      const pending = this.pending;
      this.pending = null;
      // The voiceover can outlast the script. Keep the tab reserved through
      // that tail so Stop/Escape still cancel the actual recording.
      pending.resolve({ keywordMs: message.keywordMs, endMs: message.endMs });
    } else if (message.type === 'error' || message.type === 'stopped') {
      const error = new Error(message.message || 'Take stopped.');
      this.finish(error);
      this.onChange({ state: 'error', message: error.message });
    }
  }

  async prepare({ id, text, keyword, cueMs, endMs }) {
    if (!this.selected) throw new Error('Pick a field on the page first.');
    if (this.take) throw new Error('A take is already in progress.');
    this.take = id;
    const port = this.selected;
    try {
      await this.focusTarget();
      if (this.take !== id) throw new Error('Take stopped.');
      return await new Promise((resolve, reject) => {
        this.pending = { phase: 'prepare', resolve, reject };
        const lease = chrome.runtime.connect({ name: 'pt-creator-lease' });
        this.lease = lease;
        lease.onDisconnect.addListener(() => {
          void chrome.runtime.lastError;
          if (this.lease === lease) this.lose('The recording session disconnected. Pick the field again.');
        });
        lease.onMessage.addListener(message => {
          if (this.lease !== lease) return;
          if (message.type === 'stop') this.stop();
          else if (message.type === 'error') this.finish(new Error(message.message));
          else if (message.type === 'reserved') {
            if (this.stopping === id) { this.finish(new Error('Take stopped.')); return; }
            // Keep the service worker reservation alive during long narrations.
            this.heartbeat = setInterval(() => lease.postMessage({ type: 'active' }), 20000);
            try { port.postMessage({ type: 'prepare', id, text, keyword, cueMs, endMs }); }
            catch (error) { this.lose(error.message); }
          }
        });
        lease.postMessage({ type: 'reserve', documentId: this.ports.get(port) });
      });
    } catch (error) {
      if (this.take === id) this.finish(error);
      throw error;
    }
  }

  play({ id, zeroEpochMs }) {
    if (!this.selected || this.take !== id || this.pending || this.stopping === id) {
      return Promise.reject(new Error('The prepared take is no longer available.'));
    }
    return new Promise((resolve, reject) => {
      this.pending = { phase: 'play', resolve, reject };
      try { this.selected.postMessage({ type: 'play', id, zeroEpochMs }); }
      catch (error) { this.lose(error.message); }
    });
  }

  stop() {
    if (!this.take) return Promise.resolve();
    if (this.stopResult) return this.stopResult;
    this.stopping = this.take;
    const result = this.stopResult = new Promise(resolve => { this.resolveStop = resolve; });
    if (!this.lease) this.finish(new Error('Take stopped.'));
    else {
      // A frozen or destroyed document may never acknowledge Stop. Disconnect
      // the port so it will cancel, and require a fresh pick before a new take.
      this.stopTimer = setTimeout(() => this.lose('The field did not respond. Pick it again.'), 3000);
      try { this.selected.postMessage({ type: 'stop', id: this.take }); }
      catch (error) { this.lose(error.message); }
    }
    return result;
  }

  finishTake(id) {
    if (id !== this.take) return;
    try { this.selected?.postMessage({ type: 'finish', id }); }
    finally { this.finish(); }
  }

  close() {
    chrome.tabs.onUpdated.removeListener(this.updated);
    chrome.tabs.onRemoved.removeListener(this.removed);
    this.lose('Creator closed.');
  }
}
