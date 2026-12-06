if (typeof globalThis.PT_DEBUG === "undefined") {
  globalThis.PT_DEBUG = false;
  globalThis.debug = {
    log: (...a) => { if (globalThis.PT_DEBUG) console.log(...a); },
    warn: (...a) => { if (globalThis.PT_DEBUG) console.warn(...a); }
  };
}

class PopupController {
  constructor() {
    this.textVersion = 0;
    this.sourceRevision = 0;
    this.rememberSourceText = true;
    this.textInput = document.getElementById('textInput');
    this.rememberText = document.getElementById('rememberText');
    this.deleteSavedText = document.getElementById('deleteSavedText');
    this.speedSlider = document.getElementById('speedSlider');
    this.speedValue = document.getElementById('speedValue');
    this.typoChanceSlider = document.getElementById('typoChanceSlider');
    this.typoChanceValue = document.getElementById('typoChanceValue');
    this.startButton = document.getElementById('startTyping');
    this.stopButton = document.getElementById('stopTyping');
    this.pauseButton = document.getElementById('pauseTyping');
    this.resetButton = document.getElementById('resetTyping');
    this.loadClipboardButton = document.getElementById('loadClipboard');
    this.openFloatingUIButton = document.getElementById('openFloatingUI');
    this.findInputsButton = document.getElementById('findInputs');
    this.status = document.getElementById('status');
    this.elementInfo = document.getElementById('elementInfo');
    this.progressContainer = document.getElementById('progressContainer');
    this.progressBar = document.getElementById('progressBar');
    this.progressText = document.getElementById('progressText');
    
    // Navigation controls
    this.navigationControls = document.getElementById('navigationControls');
    this.prevInputButton = document.getElementById('prevInput');
    this.nextInputButton = document.getElementById('nextInput');
    this.selectInputButton = document.getElementById('selectInput');
    this.exitNavigationButton = document.getElementById('exitNavigation');
    this.navigationStatus = document.getElementById('navigationStatus');
    
    this.progressInterval = null;
    this.sessionState = 'idle';
    this.isNavigationMode = false;
    this.tabId = null;
    this.frameOrigin = document.getElementById('frameOrigin');
    this.frameAccess = document.getElementById('frameAccess');
    document.getElementById('allowFrame').addEventListener('click', () => this.allowFrame());
    this.prepareFrames();

    this.setupEventListeners();
    this.settingsReady = this.loadSettings().catch(error => this.showStatus('Failed to load settings: ' + error.message, 'error'));
    this.checkCurrentTab();
    this.checkActiveElement();
    this.syncTypingState();
  }

  setupEventListeners() {
    // Synthetic checkbox/label clicks can generate a trusted change event.
    // Cancel their default action before it reaches the preference handler.
    document.getElementById('textPrivacy').addEventListener('click', event => {
      if (event.isTrusted !== true) event.preventDefault();
    }, true);
    this.rememberText.addEventListener('change', event => {
      if (event.isTrusted !== true) return;
      this.updateTextPrivacy('save', { rememberText: this.rememberText.checked });
    });
    this.deleteSavedText.addEventListener('click', event => {
      if (event.isTrusted !== true) return;
      this.updateTextPrivacy('clearText');
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      const change = changes.pasteTyperSettings;
      if (area !== 'local' || !change) return;
      this.sourceRevision = change.newValue?.textRevision || 0;
      const remember = change.newValue?.rememberText !== false;
      if (this.rememberSourceText !== remember) this.textVersion++;
      this.rememberSourceText = this.rememberText.checked = remember;
      if (change.oldValue?.textRevision !== change.newValue?.textRevision ||
          (change.oldValue && 'text' in change.oldValue && !('text' in (change.newValue || {}))) ||
          (change.oldValue?.rememberText !== false && change.newValue?.rememberText === false)) {
        this.textVersion++;
        this.textInput.value = '';
      }
    });
    this.speedSlider.addEventListener('input', () => {
      const speed = this.speedSlider.value;
      this.speedValue.textContent = `${speed}ms`;
      this.saveSettings('speed');
    });

    if (this.typoChanceSlider) {
      this.typoChanceSlider.addEventListener('input', () => {
        this.typoChanceValue.textContent = PTTypoRate.formatPercent(this.typoChanceSlider.value);
        this.saveSettings('typoChance');
      });
    }

    document.getElementById('checkEditor')?.addEventListener('click', () => this.checkEditor());
    document.getElementById('openRows')?.addEventListener('click', () => this.openRowWindow());

    this.loadClipboardButton.addEventListener('click', () => {
      this.loadFromClipboard();
    });

    if (this.openFloatingUIButton) {
      this.openFloatingUIButton.addEventListener('click', () => {
        this.openFloatingUI();
      });
    }

    this.startButton.addEventListener('click', () => {
      this.startTyping();
    });

    this.stopButton.addEventListener('click', () => {
      this.stopTyping();
    });

    this.pauseButton.addEventListener('click', () => {
      this.togglePause();
    });

    this.resetButton.addEventListener('click', () => {
      this.resetTyping();
    });

    this.findInputsButton.addEventListener('click', () => {
      this.findInputFields();
    });

    // Navigation control event listeners
    this.prevInputButton.addEventListener('click', () => {
      this.navigatePrevious();
    });

    this.nextInputButton.addEventListener('click', () => {
      this.navigateNext();
    });

    this.selectInputButton.addEventListener('click', () => {
      this.selectCurrentInput();
    });

    this.exitNavigationButton.addEventListener('click', () => {
      this.exitNavigation();
    });

    this.textInput.addEventListener('input', () => {
      this.textEdited = true;
      this.textVersion++;
      this.saveSettings('text');
    });
  }

  async checkEditor() {
    const button = document.getElementById('checkEditor');
    const report = document.getElementById('checkReport');
    button.disabled = true;
    report.textContent = 'Checking the selected editor…';
    try {
      const { result, origin, hostUrl, editorUrl, embedded } = await this.sendMessageToTab({ action: 'checkEditor' });
      if (!result) throw new Error('Refresh the test page and select its empty editor again.');
      PTEditorCheckReport.render(report, result, { origin, hostUrl, editorUrl, embedded, version: chrome.runtime.getManifest().version });
    } catch (error) {
      report.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  async openRowWindow() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const panelUrl = chrome.runtime.getURL('rows/panel.html');
      const url = panelUrl + '#' + tab.id;
      const panels = await chrome.tabs.query({ url: panelUrl + '*' });
      const existing = panels.find(panel => panel.url === url);
      if (existing) await chrome.windows.update(existing.windowId, { focused: true });
      else await chrome.windows.create({ url, type: 'popup', width: 480, height: 650 });
      window.close();
    } catch (error) { this.showStatus(error.message, 'error'); }
  }

  async loadFromClipboard() {
    try {
      const version = this.textVersion;
      await this.settingsReady;
      const revision = this.sourceRevision;
      this.showStatus('Loading from clipboard...', 'info');
      // With the clipboardRead permission this is reliable inside the popup.
      const text = await navigator.clipboard.readText();
      if (version !== this.textVersion) return;
      if (!text) {
        this.showStatus('Clipboard is empty', 'error');
        return;
      }
      const saved = await this.settingsRequest('save', { text }, revision);
      if (version !== this.textVersion || (saved.textRevision || 0) !== revision) return;
      this.textInput.value = text;
      this.showStatus('Clipboard text loaded', 'success');
    } catch (error) {
      this.showStatus('Could not read clipboard. Copy some text and try again.', 'error');
      debug.warn('Clipboard read failed:', error && error.message);
    }
  }

  async startTyping() {
    const text = this.textInput.value;
    
    if (!text) {
      this.showStatus('Please enter some text to type', 'error');
      return;
    }

    try {
      this.showStatus('Looking for input field...', 'info');
      this.startButton.disabled = true;
      
      // Get current settings
      const typoChance = PTTypoRate.toProbability(this.typoChanceSlider?.value);
      const speed = parseInt(this.speedSlider.value);

      const response = await this.sendMessageToTab({
        action: 'startTyping',
        text: text,
        targetElement: true,
        typoChance: typoChance,
        speed: speed
      });
      
      if (response && response.success) {
        this.showStatus('Typing started!', 'success');
        this.startProgressTracking();
        this._setControls(true);
      } else {
        const err = (response && response.error) || '';
        if (err.includes('No editable input field') || err.includes('No editable field found')) {
          this.showStatus('No input field found. Click on the document first!', 'error');
        } else {
          this.showStatus('Failed to start typing' + (err ? ': ' + err : ''), 'error');
        }
        this.startButton.disabled = false;
      }
    } catch (error) {
      if (error.message.includes('No editable input field') || error.message.includes('No editable field found')) {
        this.showStatus('No input field found. Click on the document first!', 'error');
      } else {
        this.showStatus('Error: ' + error.message, 'error');
      }
      this.startButton.disabled = false;
    }
  }

  async stopTyping() {
    try {
      await this.sendMessageToTab({ action: 'stopTyping' });
      this.showStatus('Typing stopped', 'info');
      this._setControls(false);
    } catch (error) {
      this.showStatus('Error stopping: ' + error.message, 'error');
    }
  }

  async togglePause() {
    try {
      await this.sendMessageToTab({ action: this.sessionState === 'paused' ? 'resumeTyping' : 'pauseTyping' });
      await this.syncTypingState();
    } catch (error) { this.showStatus('Error toggling pause: ' + error.message, 'error'); }
  }

  async resetTyping() {
    try {
      await this.sendMessageToTab({ action: 'resetTyping' });
      this.showStatus('All text in the selected field was cleared', 'info');
      this._setControls(false);
    } catch (error) {
      this.showStatus('Error resetting: ' + error.message, 'error');
    }
  }

  renderTypingState(progress) {
    const state = progress.state || (progress.isTyping ? progress.isPaused ? 'paused' : 'running' : 'idle');
    const changed = state !== this.sessionState || progress.sessionId !== this.lastSessionId;
    this.sessionState = state;
    this.lastSessionId = progress.sessionId;
    const active = state === 'running' || state === 'paused';
    const clearing = state === 'clearing';
    this._setControls(active || clearing);
    this.startButton.disabled = active || clearing || state === 'stopping';
    this.pauseButton.disabled = !active;
    this.stopButton.disabled = !(active || clearing);
    this.pauseButton.textContent = state === 'paused' ? 'Resume' : 'Pause';
    this.pauseButton.style.backgroundColor = state === 'paused' ? '#16a34a' : '#f59e0b';
    this.progressContainer.style.display = active ? 'block' : 'none';
    this.progressBar.style.width = `${progress.total ? progress.position / progress.total * 100 : 0}%`;
    this.progressText.textContent = `${progress.position} / ${progress.total}`;
    this.progressBar.style.backgroundColor = state === 'paused' ? '#f59e0b' : '';
    if (!changed) return;
    if (state === 'error') this.showStatus(progress.error || 'Typing failed', 'error');
    else if (state === 'stopped') this.showStatus('Typing stopped', 'info');
    else if (state === 'stopping') this.showStatus('Stopping...', 'info');
    else if (state === 'clearing') this.showStatus('Clearing selected field...', 'info');
    else if (state === 'completed') this.showStatus(progress.deliveryVerified === false
      ? 'Keystrokes sent. Check the document for missing text.' : 'Typing complete',
    progress.deliveryVerified === false ? 'info' : 'success');
    else if (state === 'paused') this.showStatus('Typing paused', 'info');
    else if (state === 'running') this.showStatus('Typing...', 'info');
  }

  startProgressTracking() {
    if (!this.progressInterval) this.progressInterval = setInterval(() => this.syncTypingState(), 250);
  }

  stopProgressTracking() {
    if (this.progressInterval) {
      clearInterval(this.progressInterval);
      this.progressInterval = null;
    }
    this.progressContainer.style.display = 'none';
    this.progressBar.style.width = '0%';
    this.progressText.textContent = '0 / 0';
  }

  // Single source of truth for the Start / Pause / Stop button visibility.
  _setControls(typing) {
    this.startButton.style.display = typing ? 'none' : 'block';
    this.pauseButton.style.display = typing ? 'block' : 'none';
    this.stopButton.style.display = typing ? 'block' : 'none';
    if (this.helpText) this.helpText.style.display = typing ? 'block' : 'none';
    if (!typing) {
      this.startButton.disabled = false;
      this.pauseButton.textContent = 'Pause';
      this.pauseButton.style.backgroundColor = '#f59e0b';
    }
  }

  // On popup open, reflect whatever the content script is currently doing so the
  // buttons aren't stuck showing Pause/Stop after typing finished (or vice versa).
  async syncTypingState() {
    try {
      const response = await this.sendMessageToTab({ action: 'getTypingProgress' });
      this.renderTypingState(response);
      this.startProgressTracking();
    } catch (error) {
      this.stopProgressTracking();
      this._setControls(false);
      this.showStatus(error.message, 'error');
    }
  }

  async findInputFields() {
    try {
      if (this.isNavigationMode) {
        // Already in navigation mode, exit it
        await this.exitNavigation();
        return;
      }

      this.showStatus('Starting input navigation mode...', 'info');
      
      const response = await this.sendMessageToTab({ action: 'startInputNavigation' });
      
      if (response && response.success && response.count > 0) {
        this.isNavigationMode = true;
        this.navigationControls.style.display = 'block';
        this.findInputsButton.textContent = 'Exit';
        this.findInputsButton.style.backgroundColor = '#ef4444';
        this.findInputsButton.style.color = '#fff';
        this.findInputsButton.style.borderColor = '#ef4444';
        
        this.updateNavigationStatus(response.selectedIndex + 1, response.count);
        this.showStatus(`Found ${response.count} input field(s)! Use buttons below to navigate.`, 'success');
      } else if (response && response.canvasEditor) {
        this.showStatus('Google Docs/Slides: double-click a text box to edit it, then press Start (no need to navigate).', 'info');
      } else if (response && response.count === 0) {
        this.showStatus('No input fields found on this page', 'error');
      } else {
        this.showStatus('Failed to start navigation mode', 'error');
      }
    } catch (error) {
      this.showStatus('Error starting navigation: ' + error.message, 'error');
    }
  }

  async navigatePrevious() {
    try {
      const response = await this.sendMessageToTab({ action: 'navigatePrevious' });
      if (response && response.success) {
        this.updateNavigationStatus(response.selectedIndex + 1, response.total);
      }
    } catch (error) {
      this.showStatus('Navigation error: ' + error.message, 'error');
    }
  }

  async navigateNext() {
    try {
      const response = await this.sendMessageToTab({ action: 'navigateNext' });
      if (response && response.success) {
        this.updateNavigationStatus(response.selectedIndex + 1, response.total);
      }
    } catch (error) {
      this.showStatus('Navigation error: ' + error.message, 'error');
    }
  }

  async selectCurrentInput() {
    try {
      const response = await this.sendMessageToTab({ action: 'selectCurrentInput' });
      if (response && response.success) {
        this.showStatus('Input field selected!', 'success');
        await this.exitNavigation();
      } else {
        this.showStatus('Failed to select input field', 'error');
      }
    } catch (error) {
      this.showStatus('Error selecting input: ' + error.message, 'error');
    }
  }

  async exitNavigation() {
    try {
      await this.sendMessageToTab({ action: 'stopInputNavigation' });
      this.isNavigationMode = false;
      this.navigationControls.style.display = 'none';
      this.findInputsButton.textContent = 'Navigate';
      this.findInputsButton.style.backgroundColor = '';
      this.findInputsButton.style.color = '';
      this.findInputsButton.style.borderColor = '';
      this.showStatus('Navigation mode exited', 'info');
    } catch (error) {
      console.error('Exit navigation error:', error);
    }
  }

  updateNavigationStatus(current, total) {
    this.navigationStatus.textContent = `Input ${current} / ${total}`;
  }

  async checkCurrentTab() {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = tabs[0];
      const url = (tab && tab.url) || '';

      if (url.startsWith('chrome://') || url.startsWith('chrome-extension://')) {
        this.elementInfo.textContent = 'Extension pages not supported. Navigate to a regular website.';
        this.elementInfo.style.display = 'block';
        this.startButton.disabled = true;
        this.findInputsButton.disabled = true;
      }
    } catch (error) {
      debug.log('Could not check current tab:', error);
    }
  }

  _renderActiveElementInfo({ tagName, type, id, className, isEditable }) {
    let desc = (tagName || '').toLowerCase();
    if (type) desc += `[type="${type}"]`;
    if (id) desc += `#${id}`;
    if (className && typeof className === 'string') {
      const firstClass = className.split(' ').filter(Boolean)[0];
      if (firstClass) desc += `.${firstClass}`;
    }

    // Clear and rebuild via DOM API — page-derived values go to textContent only.
    this.elementInfo.textContent = '';
    const label = document.createElement('span');
    label.textContent = isEditable ? 'Active element: ' : 'Active element: ';
    const code = document.createElement('code');
    code.textContent = desc;
    const trailing = document.createElement('span');
    trailing.textContent = isEditable ? ' (editable)' : ' (not editable)';

    this.elementInfo.appendChild(label);
    this.elementInfo.appendChild(code);
    this.elementInfo.appendChild(trailing);

    this.elementInfo.style.display = 'block';
  }

  async checkActiveElement() {
    try {
      const response = await this.sendMessageToTab({ action: 'getActiveElement' });
      if (response) {
        this._renderActiveElementInfo(response);
      }
    } catch (error) {
      this.elementInfo.textContent = 'Content script not ready. Try refreshing the page.';
      this.elementInfo.style.display = 'block';
      debug.log('Could not check active element:', error);
    }
  }

  sendMessage(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(response);
        }
      });
    });
  }

  async sendMessageToTab(message) {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    const url = (tab && tab.url) || '';

    // Check if tab URL is valid for content scripts
    if (url.startsWith('chrome://') || url.startsWith('chrome-extension://') || url.startsWith('moz-extension://')) {
      throw new Error('Extension cannot run on this page. Please navigate to a regular website.');
    }

    let response;
    try {
      response = await chrome.runtime.sendMessage({ action: 'ptRoute', tabId: tab.id, message });
    } catch (error) {
      if (!/Could not establish connection|Receiving end does not exist/.test(error.message)) throw error;
      throw new Error('Paste Typer lost its connection. Refresh this page and reopen the extension. If it still fails, re-enable Paste Typer in Chrome extensions.');
    }
    if (!response) throw new Error('Paste Typer is not responding. Reopen the extension and try again.');
    if (response.success === false) {
      const error = response.error || 'The command failed.';
      throw new Error(/Could not establish connection|Receiving end does not exist/.test(error)
        ? 'Paste Typer lost its connection. Refresh this page and reopen the extension. If it still fails, re-enable Paste Typer in Chrome extensions.'
        : error);
    }
    return response;
  }

  async prepareFrames() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      this.tabId = tab.id;
      const response = await chrome.runtime.sendMessage({ action: 'ptPrepare', tabId: tab.id });
      this.frameOrigin.textContent = '';
      for (const origin of response.missingOrigins || []) {
        const option = document.createElement('option');
        option.value = origin;
        option.textContent = new URL(origin).host;
        this.frameOrigin.appendChild(option);
      }
      this.frameAccess.style.display = this.frameOrigin.options.length ? 'block' : 'none';
    } catch (error) {
      debug.warn('Could not discover embedded editors:', error.message);
    }
  }

  async allowFrame() {
    // Called directly by a button click: Chrome requires a user gesture.
    const origin = this.frameOrigin.value;
    if (!origin) return;
    try {
      const granted = await chrome.permissions.request({ origins: [origin] });
      if (!granted) {
        this.showStatus('Site access was not granted. You can still use fields on the main page.', 'info');
        return;
      }
      await this.prepareFrames();
      this.showStatus('Access enabled. Click inside the editor, then reopen Paste Typer or use Floating UI.', 'success');
    } catch (error) {
      this.showStatus('Could not enable editor access: ' + error.message, 'error');
    }
  }

  showStatus(message, type) {
    clearTimeout(this.statusTimeout);
    this.status.textContent = message;
    this.status.className = `status ${type}`;
    this.status.style.display = 'block';
    
    if (type === 'success' || type === 'info') {
      this.statusTimeout = setTimeout(() => {
        this.status.style.display = 'none';
      }, 3000);
    }
  }

  async settingsRequest(operation, settings, textRevision = this.sourceRevision) {
    const response = await chrome.runtime.sendMessage({ action: 'ptSettings', operation, settings, textRevision });
    if (!response?.success) throw new Error(response?.error || 'Settings are unavailable.');
    return response.settings;
  }

  async updateTextPrivacy(operation, settings) {
    this.textVersion++;
    try {
      const saved = await this.settingsRequest(operation, settings);
      this.rememberSourceText = this.rememberText.checked = saved.rememberText;
      if (operation === 'clearText' || !saved.rememberText) this.textInput.value = '';
      this.showStatus(operation === 'clearText' ? 'Saved text deleted' :
        saved.rememberText ? 'New text will be remembered' : 'Text will no longer be saved', 'info');
    } catch (error) {
      this.showStatus('Failed to change text privacy: ' + error.message, 'error');
    }
  }

  async saveSettings(field = 'text') {
    const values = { text: this.textInput.value, speed: this.speedSlider.value,
      typoChance: this.typoChanceSlider ? this.typoChanceSlider.value : '5' };
    const version = this.textVersion;
    try {
      await this.settingsReady;
      if (field === 'text' && version !== this.textVersion) return;
      await this.settingsRequest('save', { [field]: values[field] });
    } catch (error) {
      this.showStatus('Failed to save settings: ' + error.message, 'error');
    }
  }

  async loadSettings() {
      const settings = await this.settingsRequest('get');
      // A privacy change can arrive while the initial response is in flight.
      const currentSource = (settings.textRevision || 0) >= this.sourceRevision;
      if (currentSource) {
        this.sourceRevision = settings.textRevision || 0;
        this.rememberSourceText = this.rememberText.checked = settings.rememberText;
      }
      this.rememberText.disabled = this.deleteSavedText.disabled = false;
      if (settings) {
        
        // An empty selection can already be waiting for a paste before the first input event.
        if (currentSource && settings.rememberText && settings.text && !this.textEdited &&
            document.activeElement !== this.textInput) {
          this.textInput.value = settings.text;
        }
        
        if (settings.speed) {
          this.speedSlider.value = settings.speed;
          this.speedValue.textContent = `${settings.speed}ms`;
        }
        
        if (this.typoChanceSlider) {
          this.typoChanceSlider.value = PTTypoRate.normalizePercent(settings.typoChance);
          this.typoChanceValue.textContent = PTTypoRate.formatPercent(settings.typoChance);
        }
      } else {
        if (this.typoChanceSlider) {
          this.typoChanceSlider.value = PTTypoRate.normalizePercent();
          this.typoChanceValue.textContent = PTTypoRate.formatPercent();
        }
      }
  }

  async openFloatingUI() {
    try {
      // Routes through sendMessageToTab so the content script is injected on
      // demand if it isn't already present.
      await this.sendMessageToTab({ action: 'toggleFloatingUI' });
      this.showStatus('Floating UI opened', 'success');
      window.close(); // Close popup
    } catch (error) {
      this.showStatus('Error: ' + error.message, 'error');
    }
  }
}

// Initialize when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
  new PopupController();
});
