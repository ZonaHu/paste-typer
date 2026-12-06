if (typeof globalThis.PT_DEBUG === "undefined") {
  globalThis.PT_DEBUG = false;
  globalThis.debug = {
    log: (...a) => { if (globalThis.PT_DEBUG) console.log(...a); },
    warn: (...a) => { if (globalThis.PT_DEBUG) console.warn(...a); }
  };
}

class PasteTyper {
  constructor() {
    this.sessionId = 0;
    this.sessionState = 'idle';
    this.pendingInput = null;
    this.clearingSession = null;
    this.startingSession = null;
    this.isTyping = false;
    this.isPaused = false;
    this.currentText = '';
    this.currentGraphemes = [];
    this.currentPosition = 0;
    this.targetElement = null;
    this.currentAdapter = null; // 当前使用的适配器
    this.lastError = null;
    this.deliveryVerified = true;
    this.typingSpeed = 50; // Base delay between characters in ms
    this.speedVariation = 20; // Random variation in typing speed
    this.pauseChance = 0.1; // Chance of pausing during typing
    this.pauseDuration = 200; // Duration of pauses in ms
    
    // Enhanced human-like typing features
    this.typoChance = PTTypoRate.toProbability();
    this.typoChanceFromRequest = false;
    this.typoCorrectionDelay = 300; // Delay before correcting typo
    
    // Input field navigation
    this.availableInputs = [];
    this.selectedInputIndex = -1;
    this.navigationMode = false;
    this.floatingContainer = null;
    this.floatingUIController = null;
    
    this.setupMessageListener();
    this.setupKeyboardNavigation();
    this.loadTypoChanceSetting();
  }

  loadTypoChanceSetting() {
    chrome.storage.local.get(['pasteTyperSettings'], (result) => {
      if (!this.typoChanceFromRequest && result.pasteTyperSettings && result.pasteTyperSettings.typoChance !== undefined) {
        this.typoChance = PTTypoRate.toProbability(result.pasteTyperSettings.typoChance);
      }
    });
  }

  setupMessageListener() {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      if (request.action === 'getTargetInfo') {
        sendResponse({ hasTarget: !!targetTracker.getTarget() || GoogleDocsAdapter.detect(),
          invalidTarget: !!targetTracker.element && !targetTracker.getTarget(),
          changedAt: targetTracker.changedAt, focused: document.hasFocus(), isFillingRow: !!this.rowFillToken,
          isTyping: this.editInProgress, checkingEditor: !!this.checkingEditor });
      } else if (request.action === 'checkEditor') {
        this.checkEditor(request.token).then(sendResponse).catch(error => sendResponse({ success: false, error: error.message }));
      } else if (request.action === 'cancelEditorCheck') {
        if (this.checkingEditor && request.token === this.checkingEditor) this.sessionId++;
        sendResponse({ success: true });
      } else if (request.action === 'fillMappedRow') {
        editMappedRow(request).then(sendResponse);
      } else if (request.action === 'stopMappedRow') {
        this.stopMappedRow(request.token).then(() => sendResponse({ success: true }));
      } else if (request.action === 'startTyping') {
        // Update typoChance if provided
        if (request.typoChance !== undefined) {
          this.typoChance = request.typoChance;
          this.typoChanceFromRequest = true;
        }
        if (request.speed !== undefined) {
          this.typingSpeed = request.speed;
        }
        // startTyping resolves once typing has started (target found and focused);
        // report the real outcome so the popup can show "no input
        // field found" instead of a false success.
        this.startTyping(request.text, request.targetElement)
          .then(() => sendResponse({success: true}))
          .catch((error) => sendResponse({success: false, error: error.message}));
      } else if (request.action === 'stopTyping') {
        this.stopTyping().then(() => sendResponse({ success: true }));
      } else if (request.action === 'pauseTyping') {
        this.pauseTyping();
        sendResponse({success: true, isPaused: this.isPaused});
      } else if (request.action === 'resumeTyping') {
        this.resumeTyping();
        sendResponse({success: true, isPaused: this.isPaused});
      } else if (request.action === 'resetTyping') {
        this.resetTyping().then(() => {
          sendResponse({success: true});
        }).catch((error) => {
          sendResponse({success: false, error: error.message});
        });
      } else if (request.action === 'getActiveElement') {
        const element = targetTracker.getTarget() || document.activeElement;
        if (!element) {
          sendResponse({ tagName: '', type: '', id: '', className: '', isEditable: false });
        } else {
          sendResponse({
            tagName: element.tagName,
            type: element.type,
            id: element.id,
            className: element.className,
            isEditable: this.isEditableElement(element)
          });
        }
      } else if (request.action === 'findAndHighlightInputs') {
        const count = this.findAndHighlightInputs();
        sendResponse({count: count});
      } else if (request.action === 'getTypingProgress') {
        sendResponse({
          sessionId: this.sessionId,
          state: this.sessionState,
          position: this.currentPosition,
          total: this.currentGraphemes.length,
          isTyping: this.isTyping,
          isPaused: this.isPaused,
          error: this.lastError,
          deliveryVerified: this.deliveryVerified
        });
      } else if (request.action === 'startInputNavigation') {
        this.startInputNavigation();
        // Google Docs/Slides draw their text boxes on a canvas, so there are no
        // DOM inputs to enumerate. Flag it so the popup can guide the user to
        // double-click a text box and press Start instead of failing silently.
        const canvasEditor = this.availableInputs.length === 0 &&
          typeof GoogleDocsAdapter !== 'undefined' && GoogleDocsAdapter.detect();
        sendResponse({
          success: true,
          count: this.availableInputs.length,
          selectedIndex: this.selectedInputIndex,
          canvasEditor: !!canvasEditor
        });
      } else if (request.action === 'stopInputNavigation') {
        this.stopInputNavigation();
        sendResponse({success: true});
      } else if (request.action === 'selectCurrentInput') {
        const success = this.selectCurrentInput();
        sendResponse({ success, error: success ? undefined : 'The highlighted field is unavailable or could not be focused. Navigate to another field and try again.' });
      } else if (request.action === 'navigatePrevious') {
        const success = this.navigateToPrevious();
        sendResponse({
          success,
          error: success ? undefined : 'No writable text fields remain. Use Navigate again.',
          selectedIndex: this.selectedInputIndex,
          total: this.availableInputs.length
        });
      } else if (request.action === 'navigateNext') {
        const success = this.navigateToNext();
        sendResponse({
          success,
          error: success ? undefined : 'No writable text fields remain. Use Navigate again.',
          selectedIndex: this.selectedInputIndex,
          total: this.availableInputs.length
        });
      } else if (request.action === 'toggleFloatingUI') {
        sendResponse(this.toggleFloatingUI());
      }
      return true;
    });
  }

  hasPreviousFloatingPanel() {
    // After an update the DOM of a panel can outlive its controller.
    for (const host of document.querySelectorAll('div#paste-typer-floating-ui')) {
      const root = host.shadowRoot;
      if (!root || !host.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const fullPanel = root.querySelector('.pt-root .floating-header button#closeBtn') &&
        root.querySelector('.pt-root textarea#textInput');
      const fallback = root.querySelector('.floating-header')?.textContent === 'Paste Typer' &&
        root.querySelector('.floating-container > p + button.btn-primary')?.textContent === 'Close';
      if (fullPanel || fallback) return true;
    }
    return false;
  }

  requireRecoveryTarget() {
    // A fresh controller cannot infer where the previous panel meant to type.
    if (document.body && !this.floatingContainer?.isConnected &&
        this.hasPreviousFloatingPanel() && !targetTracker.getTarget()) {
      throw new Error('Choose the destination field with Navigate and Select, or click the field and reopen Paste Typer.');
    }
  }

  toggleFloatingUI() {
    targetTracker.capture(document.activeElement);
    // Check if Floating UI already exists
    let floatingContainer = this.floatingContainer;
    
    if (floatingContainer?.isConnected) {
      // Toggle visibility
      if (floatingContainer.style.display === 'none') {
        floatingContainer.style.display = 'block';
        this.floatingUIController?.syncTypingState();
        this.loadFloatingUIPosition(floatingContainer);
        this.floatingUIController?.syncTypingState();
      } else {
        this.floatingUIController?.hide();
        floatingContainer.style.display = 'none';
        this.floatingUIController?.stopProgressTracking();
      }
      return { success: true };
    }

    if (this.hasPreviousFloatingPanel()) {
      return { success: false, error: 'An older floating panel is still open. If it has a draft, copy it into the popup, choose the destination with Navigate and Select, then press Start. To reopen Floating UI, save your work and refresh this page.' };
    }

    // Create Floating UI container with Shadow DOM (for style isolation and drag support)
    floatingContainer = document.createElement('div');
    this.floatingContainer = floatingContainer;
    this.floatingUIController = null;
    floatingContainer.id = 'paste-typer-floating-ui';
    floatingContainer.style.cssText = `
      position: fixed;
      top: 100px;
      right: 20px;
      width: 350px;
      z-index: 2147483647;
      display: block;
    `;
    
    // Create shadow root
    const shadowRoot = floatingContainer.attachShadow({ mode: 'open' });
    
    // Load Floating UI content
    this._loadFloatingUIContent(shadowRoot, floatingContainer);
    
    // Ensure body exists before appending
    if (document.body) {
      document.body.appendChild(floatingContainer);
    } else {
      document.addEventListener('DOMContentLoaded', () => {
        document.body.appendChild(floatingContainer);
      });
    }
    
    // Load saved position
    this.loadFloatingUIPosition(floatingContainer);
    return { success: true };
  }

  async _loadFloatingUIContent(shadowRoot, container) {
    try {
      const response = await fetch(chrome.runtime.getURL('floating-ui.html'));
      const html = await response.text();

      // Parse the extension-owned HTML safely (no innerHTML assignment on live DOM).
      const parsed = new DOMParser().parseFromString(html, 'text/html');
      // The template is markup only; no page-world scripts may be imported.
      parsed.querySelectorAll('script').forEach(script => script.remove());

      const styles = parsed.querySelector('style');
      if (styles) {
        shadowRoot.appendChild(styles.cloneNode(true));
      }

      const bodyContent = parsed.body;
      if (bodyContent) {
        // .pt-root takes over the visual role of <body> inside the shadow tree
        // (the stylesheet targets `body, .pt-root`).
        const contentDiv = document.createElement('div');
        contentDiv.className = 'pt-root';
        for (const node of Array.from(bodyContent.childNodes)) {
          contentDiv.appendChild(document.importNode(node, true));
        }
        shadowRoot.appendChild(contentDiv);

        this.floatingUIController = new FloatingUIController(shadowRoot, container);
      }

      this._setupFloatingUIDrag(container, shadowRoot);
    } catch (error) {
      console.error('[PasteTyper] Failed to load Floating UI:', error);
      // Do not leave the uninitialized full panel above the fallback controls.
      shadowRoot.replaceChildren();
      this.floatingUIController = null;
      this._createInlineFloatingUI(shadowRoot, container);
    }
  }

  _setupFloatingUIDrag(container, shadowRoot) {
    // Find header in shadow DOM
    const findHeader = () => {
      return shadowRoot.querySelector('.floating-header') || 
             shadowRoot.querySelector('#header');
    };
    
    const setupDrag = () => {
      const header = findHeader();
      if (!header) {
        // Wait a bit for content to load
        setTimeout(setupDrag, 100);
        return;
      }
      
      // Use object to store drag state (accessible in closures)
      const dragState = {
        isDragging: false,
        dragOffset: { x: 0, y: 0 }
      };
      
      header.style.cursor = 'move';
      header.style.userSelect = 'none';
      
      const handleMouseDown = (e) => {
        if (e.isTrusted !== true) return;
        // Don't drag if clicking close button
        const target = e.target;
        if (target.classList && target.classList.contains('close-btn')) return;
        if (target.id === 'closeBtn') return;
        
        dragState.isDragging = true;
        const rect = container.getBoundingClientRect();
        dragState.dragOffset.x = e.clientX - rect.left;
        dragState.dragOffset.y = e.clientY - rect.top;
        
        // Use capture phase to ensure we catch events even if they bubble
        document.addEventListener('mousemove', handleDrag, true);
        document.addEventListener('mouseup', handleMouseUp, true);
        e.preventDefault();
        e.stopPropagation();
      };
      
      const handleDrag = (e) => {
        if (e.isTrusted !== true) return;
        if (!dragState.isDragging) return;
        
        const x = e.clientX - dragState.dragOffset.x;
        const y = e.clientY - dragState.dragOffset.y;
        
        // Constrain to viewport
        const maxX = window.innerWidth - container.offsetWidth;
        const maxY = window.innerHeight - container.offsetHeight;
        
        container.style.left = `${Math.max(0, Math.min(x, maxX))}px`;
        container.style.top = `${Math.max(0, Math.min(y, maxY))}px`;
        container.style.right = 'auto';
        e.preventDefault();
      };
      
      const handleMouseUp = (e) => {
        if (e.isTrusted !== true) return;
        if (!dragState.isDragging) return;
        
        dragState.isDragging = false;
        document.removeEventListener('mousemove', handleDrag, true);
        document.removeEventListener('mouseup', handleMouseUp, true);
        
        // Save position
        const savedX = parseInt(container.style.left) || 0;
        const savedY = parseInt(container.style.top) || 0;
        chrome.storage.local.set({
          floatingUIPosition: { x: savedX, y: savedY }
        });
      };
      
      header.addEventListener('mousedown', handleMouseDown);
    };
    
    setupDrag();
  }

  _createInlineFloatingUI(shadowRoot, container) {
    // Fallback inline UI — built without innerHTML/onclick to comply with extension CSP.
    const style = document.createElement('style');
    style.textContent = `
      * { margin: 0; padding: 0; box-sizing: border-box; }
      .floating-header { background: #202124; color: white; padding: 12px 16px; cursor: move; }
      .floating-container { padding: 16px; }
      .btn { padding: 10px; margin: 5px; border: none; border-radius: 4px; cursor: pointer; }
      .btn-primary { background: #202124; color: white; }
    `;

    const header = document.createElement('div');
    header.className = 'floating-header';
    header.textContent = 'Paste Typer';

    const body = document.createElement('div');
    body.className = 'floating-container';

    const note = document.createElement('p');
    note.textContent = 'Floating UI could not load. Reload the extension and refresh this page.';

    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn btn-primary';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', event => {
      if (event.isTrusted !== true) return;
      container.style.display = 'none';
    });

    body.appendChild(note);
    body.appendChild(closeBtn);

    shadowRoot.appendChild(style);
    shadowRoot.appendChild(header);
    shadowRoot.appendChild(body);

    this._setupFloatingUIDrag(container, shadowRoot);
  }

  loadFloatingUIPosition(container) {
    chrome.storage.local.get(['floatingUIPosition'], (result) => {
      if (result.floatingUIPosition) {
        container.style.left = `${result.floatingUIPosition.x}px`;
        container.style.top = `${result.floatingUIPosition.y}px`;
        container.style.right = 'auto';
      }
    });
  }


  isEditableElement(element) {
    return targetTracker.isEditable(element);
  }

  async startTyping(text, useActiveElement = true) {
    if (this.rowFillToken) throw new Error('A row is being filled. Stop it or wait before starting.');
    if (this.clearingSession != null) throw new Error('Clear is still in progress. Stop it or wait before starting.');
    if (this.isTyping || this.startingSession != null) {
      throw new Error('Typing is already running. Stop the current session first.');
    }

    if (this.pendingInput) throw new Error('The previous input is still settling. Try Start again.');
    this.requireRecoveryTarget();
    const sessionId = ++this.sessionId;
    this.startingSession = sessionId;
    // 使用适配器系统
    if (typeof adapterManager !== 'undefined' && adapterManager) {
      try {
        this.currentAdapter = adapterManager.getAdapter();
        debug.log('[PasteTyper] Using adapter:', this.currentAdapter.constructor.name);
        
        const targetResult = await this.currentAdapter.getTarget(useActiveElement);
        if (sessionId !== this.sessionId) return;
        
        if (!targetResult.element) {
          const errorMsg = targetResult.error || 'No editable field found. Click a text field and try again.';
          console.error('[PasteTyper]', errorMsg);
          throw new Error(errorMsg);
        }

        const targetElement = targetResult.element;
        // Fallback discovery can resolve a specialized field after the initial
        // adapter choice, such as a code box when no field was preselected.
        this.currentAdapter = adapterManager.getAdapter(targetElement);
        debug.log('[PasteTyper] Target element:', targetElement.tagName, targetElement.className);
        debug.log('[PasteTyper] Element contentEditable:', targetElement.contentEditable);
        debug.log('[PasteTyper] Element isContentEditable:', targetElement.isContentEditable);
        
        this.sessionState = 'running';
        this.isTyping = true;
        this.lastError = null;
        // Canvas editors and terminals do not expose accepted text to adapters.
        this.deliveryVerified = !(this.currentAdapter instanceof GoogleDocsAdapter ||
          this.currentAdapter instanceof XtermAdapter);
        this.isPaused = false;
        this.currentText = text.replace(/\r\n?/g, '\n');
        this.currentGraphemes = PTGraphemes.split(this.currentText);
        this.currentPosition = 0;
        this.targetElement = targetElement;

        // 使用适配器聚焦
        await this.applyInput('focus', targetElement);
        if (!await this.waitForSession(sessionId)) return;
        debug.log('[PasteTyper] Focused element, activeElement:', document.activeElement.tagName);
        
        // Start inserts at the restored caret/selection. Clearing is an explicit
        // resetTyping action, never part of starting a session.

        // 开始逐字输入（不等待完成，异步执行）
        this.continueTyping(sessionId).catch(err => {
          if (sessionId !== this.sessionId) return;
          this.sessionState = 'error';
          console.error('[PasteTyper] Typing error:', err);
          this.lastError = err.message;
          this.isTyping = false;
        });
        return;
      } catch (error) {
        if (sessionId !== this.sessionId) return;
        console.error('[PasteTyper] Adapter error:', error);
        this.sessionState = 'error';
        this.lastError = error.message;
        this.isTyping = false;
        throw error; // 重新抛出错误，让 popup 知道失败了
      } finally {
        if (this.startingSession === sessionId) this.startingSession = null;
      }
    } else {
      this.startingSession = null;
      throw new Error('Adapter manager not available');
    }
  }

  async waitForSession(sessionId) {
    while (sessionId === this.sessionId && this.isTyping && this.isPaused) await this.sleep(20);
    return sessionId === this.sessionId && this.isTyping;
  }

  async applyInput(method, ...args) {
    const operation = Promise.resolve(this.currentAdapter[method](...args));
    this.pendingInput = operation;
    try { return await operation; }
    finally { if (this.pendingInput === operation) this.pendingInput = null; }
  }

  async continueTyping(sessionId = this.sessionId) {
    const CHUNK_SIZE = 50; // 长文本分块输入，避免页面卡死
    
    while (this.currentPosition < this.currentGraphemes.length && this.isTyping && sessionId === this.sessionId) {
      // Check if paused
      if (this.isPaused) {
        await this.sleep(100);
        continue;
      }
      
      // 对于长文本，分块输入以避免页面卡死
      const remaining = this.currentGraphemes.length - this.currentPosition;
      const chunkSize = remaining > CHUNK_SIZE ? CHUNK_SIZE : remaining;
      
      for (let i = 0; i < chunkSize && this.currentPosition < this.currentGraphemes.length && this.isTyping && sessionId === this.sessionId; i++) {
        if (this.isPaused) break;
        
        const char = this.currentGraphemes[this.currentPosition];
        
        // Check for typo (before typing the character)
        if (this.typoChance > 0 && Math.random() < this.typoChance && this.shouldMakeTypo(char)) {
          await this.makeTypoAndCorrect(char, sessionId);
          continue; // Skip normal typing for this character
        }
        
        // Get delay based on character type
        const delay = this.getRandomDelay();
        await this.sleep(delay);
        
        // Random pause simulation
        if (Math.random() < this.pauseChance) {
          await this.sleep(this.pauseDuration);
        }
        if (!await this.waitForSession(sessionId)) break;
        
        // Type the character using the adapter
        const result = await this.applyInput('typeCharacter', this.targetElement, char);
        if (!result.success) {
          throw new Error(result.error || 'The editor did not accept input.');
        }
        if (sessionId !== this.sessionId) return;
        this.currentPosition++;
      }
      
      // 每处理一个 chunk 后稍作休息，避免页面卡死
      if (this.currentPosition < this.currentGraphemes.length && this.isTyping && sessionId === this.sessionId) {
        await this.sleep(10);
      }
    }
    
    if (sessionId === this.sessionId && this.currentPosition >= this.currentGraphemes.length) {
      this.sessionState = 'completed';
      this.isTyping = false;
      this.isPaused = false;
    }
  }

  shouldMakeTypo(char) {
    // Single-line fields hold IDs, numbers and passwords. A typo and its
    // backspace can be reshaped by the page's formatter, so never risk it there.
    // Code boxes replace a whole box per correction, so they keep typos.
    if (this.targetElement?.tagName === 'INPUT' && !(this.currentAdapter instanceof SplitCodeInputAdapter)) return false;
    // A terminal runs each key as it arrives: a wrong key can be a command
    // (vim, less, a y/n prompt) before its Backspace follows.
    if (this.currentAdapter instanceof XtermAdapter) return false;
    // Don't make typos on spaces, newlines, or very short text
    if (char === ' ' || char === '\n' || char === '\t') {
      return false;
    }
    // Don't make typos if we're near the end
    if (this.currentPosition > this.currentGraphemes.length - 5) {
      return false;
    }
    // Only make typos on letters and numbers
    return /^[a-zA-Z0-9]$/.test(char);
  }

  async makeTypoAndCorrect(correctChar, sessionId = this.sessionId) {
    if (!await this.waitForSession(sessionId)) return;
    const typoChar = this.generateTypo(correctChar);
    if (!typoChar) {
      this.requireInput(await this.applyInput('typeCharacter', this.targetElement, correctChar));
      if (sessionId === this.sessionId) this.currentPosition++;
      return;
    }
    this.requireInput(await this.applyInput('typeCharacter', this.targetElement, typoChar));
    await this.sleep(this.typoCorrectionDelay);
    if (!await this.waitForSession(sessionId)) return;
    this.requireInput(await this.applyInput('simulateBackspace', this.targetElement));
    await this.sleep(50 + Math.random() * 50);
    if (!await this.waitForSession(sessionId)) return;
    this.requireInput(await this.applyInput('typeCharacter', this.targetElement, correctChar));
    if (sessionId === this.sessionId) this.currentPosition++;
  }

  generateTypo(char) {
    // Common keyboard layout for adjacent key typos
    const keyboardLayout = {
      'q': ['w', 'a'], 'w': ['q', 'e', 's'], 'e': ['w', 'r', 'd'], 'r': ['e', 't', 'f'],
      't': ['r', 'y', 'g'], 'y': ['t', 'u', 'h'], 'u': ['y', 'i', 'j'], 'i': ['u', 'o', 'k'],
      'o': ['i', 'p', 'l'], 'p': ['o', 'l'],
      'a': ['q', 's', 'z'], 's': ['a', 'd', 'w', 'x'], 'd': ['s', 'f', 'e', 'c'],
      'f': ['d', 'g', 'r', 'v'], 'g': ['f', 'h', 't', 'b'], 'h': ['g', 'j', 'y', 'n'],
      'j': ['h', 'k', 'u', 'm'], 'k': ['j', 'l', 'i'], 'l': ['k', 'o'],
      'z': ['a', 'x'], 'x': ['z', 'c', 's'], 'c': ['x', 'v', 'd'], 'v': ['c', 'b', 'f'],
      'b': ['v', 'n', 'g'], 'n': ['b', 'm', 'h'], 'm': ['n', 'j'],
      '1': ['2', 'q'], '2': ['1', '3', 'w'], '3': ['2', '4', 'e'], '4': ['3', '5', 'r'],
      '5': ['4', '6', 't'], '6': ['5', '7', 'y'], '7': ['6', '8', 'u'], '8': ['7', '9', 'i'],
      '9': ['8', '0', 'o'], '0': ['9', 'p']
    };
    
    const lowerChar = char.toLowerCase();
    if (keyboardLayout[lowerChar]) {
      const adjacentKeys = keyboardLayout[lowerChar];
      const typo = adjacentKeys[Math.floor(Math.random() * adjacentKeys.length)];
      // Preserve case
      return char === char.toUpperCase() ? typo.toUpperCase() : typo;
    }
    
    return null;
  }

  requireInput(result) {
    if (!result || !result.success) throw new Error(result?.error || 'The editor did not accept input.');
  }

  getRandomDelay() {
    // Generate human-like typing delays
    const baseDelay = this.typingSpeed;
    const variation = (Math.random() - 0.5) * this.speedVariation;
    return Math.max(10, baseDelay + variation);
  }

  findBestEditableElement() {
    // Try to find the most likely input element with broader search
    const selectors = [
      'input[type="text"]',
      'input[type="email"]', 
      'input[type="password"]',
      'input[type="search"]',
      'input[type="url"]',
      'input[type="tel"]',
      'input:not([type])', // Default input type is text
      'textarea',
      '[contenteditable="true"]',
      '[contenteditable=""]', // Sometimes contenteditable has empty value
      'div[contenteditable]',
      'p[contenteditable]',
      'span[contenteditable]'
    ];
    
    const inputs = Array.from(document.querySelectorAll(selectors.join(', '))).filter(input => this.isEditableElement(input));
    
    if (inputs.length === 0) {
      // Last resort: look for any element with contenteditable
      const editables = Array.from(document.querySelectorAll('[contenteditable]')).filter(input => this.isEditableElement(input));
      if (editables.length > 0) {
        return [...editables].find(element => targetTracker.isEditable(element) &&
          element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0) || null;
      }
      return null;
    }
    
    // Scoring system to find the best input
    let bestElement = null;
    let bestScore = -1;
    
    for (let input of inputs) {
      let score = 0;
      const rect = input.getBoundingClientRect();
      
      // Skip invisible elements
      if (!targetTracker.isEditable(input) || rect.width === 0 || rect.height === 0) continue;
      
      // Prioritize focused element
      if (input === document.activeElement) score += 100;
      
      // Prioritize visible elements
      if (rect.width > 0 && rect.height > 0) score += 50;
      
      // Prioritize larger elements
      score += Math.min(rect.width * rect.height / 1000, 20);
      
      // Prioritize elements in viewport
      if (rect.top >= 0 && rect.left >= 0 && 
          rect.bottom <= window.innerHeight && 
          rect.right <= window.innerWidth) {
        score += 30;
      }
      
      // Prioritize standard input types
      if (input.tagName === 'INPUT' || input.tagName === 'TEXTAREA') {
        score += 20;
      }
      
      // Prefer elements that look like text input fields
      const placeholder = input.placeholder || input.getAttribute('aria-label') || '';
      if (placeholder.toLowerCase().includes('text') || 
          placeholder.toLowerCase().includes('message') ||
          placeholder.toLowerCase().includes('comment') ||
          placeholder.toLowerCase().includes('write')) {
        score += 10;
      }
      
      if (score > bestScore) {
        bestScore = score;
        bestElement = input;
      }
    }
    
    return bestElement;
  }

  get editInProgress() {
    return this.isTyping || this.startingSession != null || this.clearingSession != null ||
      !!this.pendingInput || !!this.rowFillToken;
  }

  async checkEditor(token) {
    if (this.editInProgress) throw new Error('Finish the current edit before checking this editor.');
    const el = targetTracker.getTarget();
    if (!el || el !== targetTracker.activeElement()) throw new Error('Click an empty test editor on the page first.');
    if (GoogleDocsAdapter.detect() || (el.isContentEditable && this.isProtectedBlockEditor(el))) {
      throw new Error('Choose a text box or simple editable region with readable text.');
    }
    const sessionId = this.sessionId;
    const url = location.href;
    const topLocation = () => {
      try { return window.top.location.href; }
      catch { return null; } // Ask the router when this frame cannot read its parent.
    };
    const topUrl = topLocation();
    // A sibling or parent frame can regain focus while this frame still
    // remembers its own active element. Recheck the browser's full focus chain.
    const confirmPage = window !== window.top
      ? () => chrome.runtime.sendMessage({ action: 'ptCheckEditorPage', token })
      : undefined;
    // A toolbar popup can own window focus while its tab is still visible.
    let leftPage = document.hidden;
    const onVisibility = () => { if (document.hidden) leftPage = true; };
    document.addEventListener('visibilitychange', onVisibility);
    const isCurrent = () => !leftPage && !document.hidden && sessionId === this.sessionId &&
      location.href === url && topLocation() === topUrl &&
      targetTracker.element === el && targetTracker.activeElement() === el;
    this.checkingEditor = token;
    try {
      this.pendingInput = PTEditorCheck.run(el, { isCurrent, confirmPage });
      const result = await this.pendingInput;
      return { success: true, result, origin: location.origin };
    } finally {
      document.removeEventListener('visibilitychange', onVisibility);
      this.checkingEditor = false;
      this.pendingInput = null;
    }
  }

  async stopMappedRow(token) {
    if (!this.rowFillToken || token !== this.rowFillToken) return;
    this.rowFillStopped = true;
    await this.rowFillDone;
  }

  async stopTyping() {
    if (this.rowFillToken) {
      await this.stopMappedRow(this.rowFillToken);
      return;
    }
    const sessionId = ++this.sessionId;
    this.clearingSession = null;
    this.startingSession = null;
    this.isTyping = false;
    this.isPaused = false;
    this.sessionState = 'stopping';
    // Acknowledgement follows any already-dispatched edit; no adapter operation
    // may mutate the page after Stop has replied to its caller.
    await this.pendingInput?.catch(() => {});
    if (sessionId === this.sessionId) this.sessionState = this.clearingSession === sessionId ? 'clearing' : 'stopped';
  }

  pauseTyping() {
    if (this.isTyping) { this.isPaused = true; this.sessionState = 'paused'; }
  }

  resumeTyping() {
    if (this.isTyping) {
      // Floating controls share this document and take native focus. Restore
      // the last page field/caret without reinitializing a split-field adapter.
      // A manually selected different field stays selected; the active adapter
      // will reject that change instead of redirecting text into it.
      if (typeof targetTracker !== 'undefined' && targetTracker.isOwnUI(targetTracker.activeElement())) {
        const target = targetTracker.getTarget();
        if (target) targetTracker.restore(target);
      }
      this.isPaused = false;
      this.sessionState = 'running';
    }
  }

  isProtectedBlockEditor(element) {
    // Choosing the whole editing host can also select other blocks or the page title.
    const hostname = (globalThis.location?.hostname || '').toLowerCase();
    const notionPage = hostname === 'notion.so' || hostname.endsWith('.notion.so') ||
      hostname === 'notion.com' || hostname.endsWith('.notion.com') ||
      hostname === 'notion.site' || hostname.endsWith('.notion.site');
    return element && (notionPage || (element.isContentEditable &&
      (element.closest('.notion-page-content, [data-block-id], [data-content-editable-root="true"]') ||
        element.querySelector('[contenteditable], [data-block-id]'))));
  }

  async resetTyping() {
    if (this.checkingEditor) throw new Error('An editor check is in progress.');
    if (this.rowFillToken) throw new Error('A row is being filled. Stop it or wait before clearing.');
    if (this.clearingSession != null) throw new Error('Clear is already in progress.');
    this.requireRecoveryTarget();
    const stopping = this.stopTyping();
    const sessionId = this.sessionId;
    this.clearingSession = sessionId;
    this.sessionState = 'clearing';
    try {
      await stopping;
      this.checkClearSession(sessionId);
      await this.clearSelectedTarget(sessionId);
      this.checkClearSession(sessionId);
      this.sessionState = 'stopped';
    } catch (error) {
      if (sessionId === this.sessionId) {
        this.sessionState = 'error';
        this.lastError = error.message;
      }
      throw error;
    } finally {
      if (this.clearingSession === sessionId) this.clearingSession = null;
    }
  }

  checkClearSession(sessionId) {
    if (sessionId !== this.sessionId || this.clearingSession !== sessionId) {
      throw new Error('Clear was canceled by Stop.');
    }
  }

  async clearSelectedTarget(sessionId) {
    this.currentPosition = 0;
    this.currentText = '';
    this.currentGraphemes = [];
    
    // Try multiple strategies to find the element to clear
    let elementToClear = null;
    let fromAdapter = false;

    // Strategy 0: Ask the active adapter to resolve the target. Site-specific
    // adapters (e.g. Google Docs) locate editors that the generic DOM queries
    // below cannot find.
    const adapter = typeof adapterManager !== 'undefined' && adapterManager
      ? adapterManager.getAdapter() : null;
    if (adapter instanceof GoogleDocsAdapter) {
      throw new Error('Clear is unavailable in Google Docs/Slides. Select and delete text in the document to avoid clearing the wrong content.');
    }
    if (targetTracker.element && !targetTracker.getTarget()) {
      throw new Error('The selected input is no longer editable. Click another input and try again.');
    }
    if (adapter) {
      try {
        const targetResult = await adapter.getTarget(true);
        this.checkClearSession(sessionId);
        if (targetResult && targetResult.element) {
          elementToClear = targetResult.element;
          fromAdapter = true;
          this.currentAdapter = adapter;
          debug.log('Using adapter-resolved target:', elementToClear);
        }
      } catch (e) {
        debug.warn('Adapter getTarget failed during reset:', e);
      }
    }

    this.checkClearSession(sessionId);

    // Strategy 1: Use the stored target element
    if (!elementToClear && this.targetElement && this.isEditableElement(this.targetElement)) {
      elementToClear = this.targetElement;
      debug.log('Using stored target element:', elementToClear);
    }

    // Strategy 2: Use the currently active element
    if (!elementToClear) {
      const activeElement = document.activeElement;
      if (activeElement && this.isEditableElement(activeElement)) {
        elementToClear = activeElement;
        debug.log('Using active element:', elementToClear);
      }
    }

    // Strategy 3: Find the best editable element
    if (!elementToClear) {
      elementToClear = this.findBestEditableElement();
      debug.log('Using best editable element:', elementToClear);
    }

    if (this.isProtectedBlockEditor(elementToClear)) {
      throw new Error('Clear is unavailable in this block-based editor because it could delete other blocks or the page title. Select and delete the intended text using the editor.');
    }

    if (elementToClear && (fromAdapter || this.isEditableElement(elementToClear))) {
      // Check if this is a Monaco editor or similar complex editor
      const isMonacoEditor = this.isMonacoEditor(elementToClear);
      debug.log('Is Monaco editor:', isMonacoEditor);
      
      // Stop must wait for a Clear edit that has already been dispatched.
      const operation = (async () => {
        if (typeof adapter?.reset === 'function') {
          await adapter.reset(elementToClear);
        } else {
          // Focus the element first and ensure it's ready
          elementToClear.focus();
          await this.sleep(100); // Give focus time to settle
          this.checkClearSession(sessionId);

          // Get current text content
          let currentText = '';
          if (elementToClear.tagName === 'INPUT' || elementToClear.tagName === 'TEXTAREA') {
            currentText = elementToClear.value;
          } else if (elementToClear.contentEditable === 'true' || elementToClear.isContentEditable) {
            currentText = elementToClear.textContent || elementToClear.innerText || '';
          }

          debug.log('Element to clear:', elementToClear.tagName, 'Current text length:', currentText.length);

          // Always try to clear, even if text appears empty (might be hidden content)
          await this.simulateHumanDeletion(elementToClear, Math.max(currentText.length, 1), sessionId);
        }
      })();
      this.pendingInput = operation;
      try { await operation; }
      finally { if (this.pendingInput === operation) this.pendingInput = null; }
      this.checkClearSession(sessionId);

      // Store this as our target element for future operations
      this.targetElement = elementToClear;
    } else {
      debug.warn('No suitable element found to clear');
      throw new Error('No editable input field found to reset');
    }
  }

  async simulateHumanDeletion(element, textLength, sessionId) {
    this.checkClearSession(sessionId);
    debug.log('Starting deletion for element:', element, 'Text length:', textLength);
    element.focus();
    await this.sleep(50);
    this.checkClearSession(sessionId);
    
    // Get initial content
    let initialContent = this.getElementContent(element);
    debug.log('Initial content:', initialContent);
    
    // Try method 1: Ctrl+A then Delete
    debug.log('Trying Ctrl+A + Delete method...');
    await this.simulateSelectAllAndDelete(element, sessionId);
    this.checkClearSession(sessionId);
    
    // Check if content was cleared
    let remainingContent = this.getElementContent(element);
    debug.log('After Ctrl+A+Delete, remaining content:', remainingContent);
    
    // If content still exists, try method 2: Character-by-character backspace
    if (remainingContent.length > 0) {
      debug.log('Ctrl+A+Delete failed, trying backspace loop...');
      await this.simulateBackspaceLoop(element, remainingContent.length, sessionId);
      this.checkClearSession(sessionId);
      
      // Check again
      remainingContent = this.getElementContent(element);
      debug.log('After backspace loop, remaining content:', remainingContent);
    }
    
    // If still not cleared, try method 3: Direct clearing
    if (remainingContent.length > 0) {
      debug.log('Backspace loop failed, trying direct clear...');
      this.checkClearSession(sessionId);
      await this.directClear(element);
    }
    if (this.getElementContent(element).length > 0) {
      throw new Error('The page did not clear the selected field. Check the field and try again.');
    }
    
    debug.log('Deletion complete. Final content:', this.getElementContent(element));
  }

  getElementContent(element) {
    if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
      return element.value;
    } else if (element.contentEditable === 'true' || element.isContentEditable) {
      return element.textContent || element.innerText || '';
    }
    return '';
  }

  async simulateSelectAllAndDelete(element, sessionId) {
    this.checkClearSession(sessionId);
    // Simulate Ctrl+A (Select All)
    const ctrlAEvent = new KeyboardEvent('keydown', {
      key: 'a',
      code: 'KeyA',
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    element.dispatchEvent(ctrlAEvent);
    this.checkClearSession(sessionId);
    
    // Select all content programmatically
    if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
      if (typeof element.selectionStart === 'number') {
        element.setSelectionRange(0, element.value.length);
      }
    } else if (element.contentEditable === 'true' || element.isContentEditable) {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(element);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    
    // Small delay to make selection visible
    await this.sleep(50);
    this.checkClearSession(sessionId);
    
    // Simulate Delete key
    const deleteEvent = new KeyboardEvent('keydown', {
      key: 'Delete',
      code: 'Delete',
      keyCode: 46,
      bubbles: true,
      cancelable: true
    });
    element.dispatchEvent(deleteEvent);
    this.checkClearSession(sessionId);
    
    // Actually clear the content
    if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
      this._setNativeValue(element, '');
    } else if (element.contentEditable === 'true' || element.isContentEditable) {
      element.textContent = '';
    }

    // Dispatch input event
    const inputEvent = new Event('input', { bubbles: true, cancelable: true });
    element.dispatchEvent(inputEvent);
    
    // Dispatch keyup events
    const ctrlAUpEvent = new KeyboardEvent('keyup', {
      key: 'a',
      code: 'KeyA',
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    element.dispatchEvent(ctrlAUpEvent);
    
    const deleteUpEvent = new KeyboardEvent('keyup', {
      key: 'Delete',
      code: 'Delete',
      keyCode: 46,
      bubbles: true,
      cancelable: true
    });
    element.dispatchEvent(deleteUpEvent);
  }

  async simulateBackspaceLoop(element, textLength, sessionId) {
    this.checkClearSession(sessionId);
    // Simulate rapid backspace deletion (character by character)
    for (let i = 0; i < textLength + 5; i++) { // Add extra iterations to be sure
      this.checkClearSession(sessionId);
      // Check current content
      const currentContent = this.getElementContent(element);
      if (currentContent.length === 0) {
        debug.log('Content cleared after', i, 'backspaces');
        break;
      }
      
      // Clear falls back to deleting whole graphemes from the end. Reuse the
      // ordinary adapter so its UTF-16 and cross-node boundaries stay consistent.
      if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
        if (typeof element.selectionStart === 'number') {
          element.setSelectionRange(element.value.length, element.value.length);
        }
      } else if (element.contentEditable === 'true' || element.isContentEditable) {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(element);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      this.requireInput(await new StandardInputAdapter().simulateBackspace(element));
      
      // Small delay between backspaces (faster than typing)
      await this.sleep(10);
    }
  }

  isMonacoEditor(element) {
    // Check for Monaco editor indicators
    if (element.classList.contains('inputarea') || 
        element.classList.contains('monaco-mouse-cursor-text') ||
        element.getAttribute('aria-label')?.includes('Editor content') ||
        element.closest('.monaco-editor') ||
        element.closest('.monaco-editor-background') ||
        element.closest('.view-lines')) {
      return true;
    }
    
    // Check parent elements for Monaco indicators
    let parent = element.parentElement;
    while (parent) {
      if (parent.classList.contains('monaco-editor') ||
          parent.classList.contains('monaco-editor-background') ||
          parent.classList.contains('view-lines') ||
          parent.classList.contains('editor-container')) {
        return true;
      }
      parent = parent.parentElement;
    }
    
    return false;
  }

  async clearMonacoEditor(textarea) {
    debug.log('Detected Monaco editor, using specialized clearing...');
    
    // Focus the textarea first
    textarea.focus();
    await this.sleep(100);
    
    // Method 1: Try to find the actual editor instance and use its API first
    debug.log('Trying Monaco API access...');
    const apiSuccess = await this.tryMonacoAPI(textarea);
    if (apiSuccess) {
      debug.log('Monaco API clearing successful');
      return;
    }
    
    // Method 2: Enhanced Ctrl+A and Delete with multiple attempts
    debug.log('Trying enhanced Ctrl+A + Delete for Monaco...');
    await this.simulateEnhancedMonacoSelectAllDelete(textarea);
    
    // Check if cleared
    await this.sleep(200);
    let content = this.getMonacoContent(textarea);
    debug.log('After enhanced select all delete, content length:', content.length);
    
    if (content.length > 0) {
      // Method 3: Super aggressive keyboard clearing
      debug.log('Trying super aggressive keyboard clearing...');
      await this.simulateSuperAggressiveMonacoClear(textarea);
    }
    
    // Method 4: Last resort - try direct DOM manipulation
    await this.sleep(200);
    content = this.getMonacoContent(textarea);
    if (content.length > 0) {
      debug.log('Trying direct DOM manipulation...');
      await this.directMonacoManipulation(textarea);
    }
  }

  async tryMonacoAPI(textarea) {
    try {
      // Multiple strategies to find Monaco editor instance
      const strategies = [
        // Strategy 1: Look for closest monaco-editor
        () => {
          const editorElement = textarea.closest('.monaco-editor');
          if (editorElement && window.monaco) {
            return window.monaco.editor.getEditors().find(e => 
              e.getDomNode() === editorElement || 
              e.getDomNode().contains(textarea)
            );
          }
          return null;
        },
        
        // Strategy 2: Search all Monaco editors
        () => {
          if (window.monaco) {
            return window.monaco.editor.getEditors().find(e => 
              e.getDomNode().contains(textarea)
            );
          }
          return null;
        },
        
        // Strategy 3: Look for editor instance in DOM data
        () => {
          let element = textarea;
          while (element) {
            if (element._monacoEditor) {
              return element._monacoEditor;
            }
            if (element.editor) {
              return element.editor;
            }
            element = element.parentElement;
          }
          return null;
        }
      ];
      
      for (const strategy of strategies) {
        const editor = strategy();
        if (editor) {
          debug.log('Found Monaco editor instance via strategy, clearing...');
          editor.setValue('');
          editor.focus();
          await this.sleep(100);
          
          // Also try model operations
          const model = editor.getModel();
          if (model) {
            model.setValue('');
          }
          
          return true;
        }
      }
    } catch (e) {
      debug.log('Monaco API access failed:', e);
    }
    return false;
  }

  getMonacoContent(textarea) {
    // Try multiple ways to get Monaco content
    if (textarea.value) return textarea.value;
    if (textarea.textContent) return textarea.textContent;
    if (textarea.innerText) return textarea.innerText;
    
    // Try to find view lines content
    const editorElement = textarea.closest('.monaco-editor');
    if (editorElement) {
      const viewLines = editorElement.querySelector('.view-lines');
      if (viewLines) {
        return viewLines.textContent || viewLines.innerText || '';
      }
    }
    
    return '';
  }

  async simulateMonacoSelectAllDelete(textarea) {
    // Focus and ensure Monaco is active
    textarea.focus();
    await this.sleep(50);
    
    // Simulate Ctrl+A
    const selectAllEvent = new KeyboardEvent('keydown', {
      key: 'a',
      code: 'KeyA',
      ctrlKey: true,
      metaKey: false,
      bubbles: true,
      cancelable: true
    });
    textarea.dispatchEvent(selectAllEvent);
    
    // On Mac, try Cmd+A as well
    const selectAllMacEvent = new KeyboardEvent('keydown', {
      key: 'a',
      code: 'KeyA',
      ctrlKey: false,
      metaKey: true,
      bubbles: true,
      cancelable: true
    });
    textarea.dispatchEvent(selectAllMacEvent);
    
    await this.sleep(100);
    
    // Simulate Delete
    const deleteEvent = new KeyboardEvent('keydown', {
      key: 'Delete',
      code: 'Delete',
      bubbles: true,
      cancelable: true
    });
    textarea.dispatchEvent(deleteEvent);
    
    // Also try Backspace
    const backspaceEvent = new KeyboardEvent('keydown', {
      key: 'Backspace',
      code: 'Backspace',
      bubbles: true,
      cancelable: true
    });
    textarea.dispatchEvent(backspaceEvent);
    
    await this.sleep(50);
    
    // Dispatch keyup events
    const selectAllUpEvent = new KeyboardEvent('keyup', {
      key: 'a',
      code: 'KeyA',
      ctrlKey: true,
      bubbles: true
    });
    textarea.dispatchEvent(selectAllUpEvent);
    
    const deleteUpEvent = new KeyboardEvent('keyup', {
      key: 'Delete',
      code: 'Delete',
      bubbles: true
    });
    textarea.dispatchEvent(deleteUpEvent);
  }

  async simulateEnhancedMonacoSelectAllDelete(textarea) {
    // Multiple rounds of Ctrl+A and Delete for stubborn Monaco editors
    textarea.focus();
    
    for (let round = 0; round < 5; round++) {
      debug.log(`Monaco select all attempt ${round + 1}/5`);
      
      // Try both Ctrl+A and Cmd+A multiple times
      const selectEvents = [
        new KeyboardEvent('keydown', {
          key: 'a', code: 'KeyA', ctrlKey: true, metaKey: false,
          bubbles: true, cancelable: true
        }),
        new KeyboardEvent('keydown', {
          key: 'a', code: 'KeyA', ctrlKey: false, metaKey: true,
          bubbles: true, cancelable: true
        })
      ];
      
      for (const selectEvent of selectEvents) {
        textarea.dispatchEvent(selectEvent);
        await this.sleep(50);
      }
      
      // Multiple delete attempts
      const deleteEvents = [
        new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete', bubbles: true }),
        new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', bubbles: true }),
        new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', ctrlKey: true, bubbles: true }), // Ctrl+X
        new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', metaKey: true, bubbles: true })  // Cmd+X
      ];
      
      for (const deleteEvent of deleteEvents) {
        textarea.dispatchEvent(deleteEvent);
        await this.sleep(30);
        
        // Dispatch corresponding input and keyup events
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        textarea.dispatchEvent(new KeyboardEvent('keyup', {
          key: deleteEvent.key, code: deleteEvent.code,
          ctrlKey: deleteEvent.ctrlKey, metaKey: deleteEvent.metaKey,
          bubbles: true
        }));
        await this.sleep(30);
      }
      
      await this.sleep(100);
    }
  }

  async simulateSuperAggressiveMonacoClear(textarea) {
    debug.log('Starting super aggressive Monaco clearing...');
    textarea.focus();
    
    // Combined approach: rapid fire multiple key combinations
    const clearingMethods = [
      // Method 1: Rapid Ctrl+A + Delete
      async () => {
        for (let i = 0; i < 20; i++) {
          textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', ctrlKey: true, bubbles: true }));
          await this.sleep(10);
          textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete', bubbles: true }));
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
          await this.sleep(10);
        }
      },
      
      // Method 2: Home + Shift+End + Delete (select all alternative)
      async () => {
        for (let i = 0; i < 10; i++) {
          textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', code: 'Home', ctrlKey: true, bubbles: true }));
          await this.sleep(5);
          textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', code: 'End', ctrlKey: true, shiftKey: true, bubbles: true }));
          await this.sleep(5);
          textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete', bubbles: true }));
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
          await this.sleep(10);
        }
      },
      
      // Method 3: Massive backspace spam
      async () => {
        for (let i = 0; i < 1000; i++) {
          textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', bubbles: true }));
          if (i % 50 === 0) {
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
            await this.sleep(5);
          }
        }
      }
    ];
    
    // Run all methods
    for (const method of clearingMethods) {
      await method();
      await this.sleep(100);
    }
  }

  async directMonacoManipulation(textarea) {
    debug.log('Attempting safe Monaco manipulation...');
    
    try {
      // Method 1: Try advanced keyboard combinations that Monaco should handle
      await this.advancedMonacoKeyboardClear(textarea);
      
      // Method 2: Try to trigger Monaco's own clear commands
      await this.triggerMonacoCommands(textarea);
      
      // Method 3: Safe textarea manipulation only (avoid DOM manipulation)
      await this.safeTextareaClear(textarea);
      
    } catch (e) {
      debug.log('Safe Monaco manipulation failed:', e);
    }
  }

  async advancedMonacoKeyboardClear(textarea) {
    debug.log('Trying advanced Monaco keyboard combinations...');
    textarea.focus();
    
    // Try different selection and clearing approaches
    const clearingSequences = [
      // Sequence 1: Triple-click + Delete
      async () => {
        // Triple click to select all
        textarea.dispatchEvent(new MouseEvent('click', { detail: 3, bubbles: true }));
        await this.sleep(100);
        textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
        await this.sleep(50);
      },
      
      // Sequence 2: Ctrl+L (select line) + Delete repeatedly
      async () => {
        for (let i = 0; i < 20; i++) {
          textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', code: 'KeyL', ctrlKey: true, bubbles: true }));
          await this.sleep(10);
          textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
          await this.sleep(10);
        }
      },
      
      // Sequence 3: Home, Shift+Ctrl+End, Delete
      async () => {
        textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', ctrlKey: true, bubbles: true }));
        await this.sleep(50);
        textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', ctrlKey: true, shiftKey: true, bubbles: true }));
        await this.sleep(50);
        textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
        await this.sleep(50);
      }
    ];
    
    for (const sequence of clearingSequences) {
      await sequence();
      await this.sleep(100);
    }
  }

  async triggerMonacoCommands(textarea) {
    debug.log('Trying to trigger Monaco commands...');
    
    // Try to trigger common Monaco editor commands
    const commands = [
      // Select All + Delete
      { key: 'a', ctrlKey: true },
      { key: 'Delete' },
      
      // Clear via cut
      { key: 'a', ctrlKey: true },
      { key: 'x', ctrlKey: true },
      
      // Try undo/redo cycles to force refresh
      { key: 'z', ctrlKey: true },
      { key: 'y', ctrlKey: true },
    ];
    
    for (const cmd of commands) {
      const event = new KeyboardEvent('keydown', {
        key: cmd.key,
        ctrlKey: cmd.ctrlKey || false,
        bubbles: true,
        cancelable: true
      });
      
      textarea.dispatchEvent(event);
      await this.sleep(50);
      
      // Also dispatch to the Monaco container
      const editorElement = textarea.closest('.monaco-editor');
      if (editorElement) {
        editorElement.dispatchEvent(event);
      }
      
      await this.sleep(50);
    }
  }

  async safeTextareaClear(textarea) {
    debug.log('Trying safe textarea clearing...');
    
    // Focus and clear textarea properties safely
    textarea.focus();
    await this.sleep(100);
    
    // Clear all text properties
    textarea.value = '';
    if (textarea.textContent !== undefined) textarea.textContent = '';
    
    // Dispatch events in proper sequence
    const eventSequence = [
      new Event('focus', { bubbles: true }),
      new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }),
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }),
      new Event('input', { bubbles: true }),
      new Event('change', { bubbles: true }),
      new KeyboardEvent('keyup', { key: 'Delete', bubbles: true }),
      new KeyboardEvent('keyup', { key: 'a', ctrlKey: true, bubbles: true })
    ];
    
    for (const event of eventSequence) {
      textarea.dispatchEvent(event);
      await this.sleep(20);
    }
    
    // Force cursor to beginning
    try {
      textarea.setSelectionRange(0, 0);
    } catch (e) {
      // Ignore if selection range not supported
    }
    
    debug.log('Safe textarea clearing completed');
  }

  async directClear(element) {
    debug.log('Using direct clear method');
    
    // Focus and select all
    element.focus();
    
    if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
      // Set selection to entire content
      if (typeof element.selectionStart === 'number') {
        element.setSelectionRange(0, element.value.length);
      }
      // Clear value via native setter (React/Vue safe)
      this._setNativeValue(element, '');
      // Set cursor to beginning
      if (typeof element.selectionStart === 'number') element.setSelectionRange(0, 0);
    } else if (element.contentEditable === 'true' || element.isContentEditable) {
      // Select all content
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(element);
      selection.removeAllRanges();
      selection.addRange(range);
      
      // Clear content
      element.textContent = '';
      element.innerHTML = '';
      
      // Reset cursor
      const newRange = document.createRange();
      newRange.setStart(element, 0);
      newRange.collapse(true);
      selection.removeAllRanges();
      selection.addRange(newRange);
    }
    
    // Dispatch events to notify the page
    const events = [
      new Event('input', { bubbles: true, cancelable: true }),
      new Event('change', { bubbles: true, cancelable: true }),
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }),
      new KeyboardEvent('keyup', { key: 'Delete', bubbles: true })
    ];
    
    events.forEach(event => element.dispatchEvent(event));
    
    debug.log('Direct clear completed');
  }

  _isNavigationTarget(element) {
    if (!targetTracker.isEditable(element) || element.matches(':disabled') || element.closest('[inert]')) return false;
    if (element.matches('[data-content-editable-root="true"]')) return false;
    // Nested editable blocks share their parent's editing host; re-enabled
    // editors inside a contenteditable=false island are separate targets.
    if (!['INPUT', 'TEXTAREA'].includes(element.tagName) && element.parentElement?.isContentEditable &&
        !element.matches('[data-content-editable-leaf="true"]')) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(element);
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
      const computed = getComputedStyle(ancestor);
      if (computed.display === 'none' || computed.contentVisibility === 'hidden' || Number(computed.opacity) === 0) return false;
    }
    return true;
  }

  _findNavigationTargets() {
    return Array.from(document.querySelectorAll('input, textarea, [contenteditable]'))
      .filter(element => this._isNavigationTarget(element));
  }

  _refreshNavigationTargets() {
    const selected = this.availableInputs[this.selectedInputIndex];
    this.availableInputs.forEach(input => input.classList.remove('paste-typer-input-available', 'paste-typer-input-selected'));
    this.availableInputs = this._findNavigationTargets();
    this.selectedInputIndex = this.availableInputs.indexOf(selected);
    this.highlightAllInputs();
  }

  findAndHighlightInputs() {
    document.querySelectorAll('.paste-typer-highlight').forEach(el => {
      el.classList.remove('paste-typer-highlight');
    });
    const inputs = this._findNavigationTargets();
    let count = 0;
    
    // Add CSS for highlighting if not already added
    if (!document.getElementById('paste-typer-highlight-style')) {
      const style = document.createElement('style');
      style.id = 'paste-typer-highlight-style';
      style.textContent = `
        .paste-typer-highlight {
          outline: 3px solid #FF9800 !important;
          outline-offset: 2px !important;
          background-color: rgba(255, 152, 0, 0.1) !important;
        }
      `;
      document.head.appendChild(style);
    }
    
    inputs.forEach(input => {
      const rect = input.getBoundingClientRect();
      // Only highlight visible elements
      if (targetTracker.isEditable(input) && rect.width > 0 && rect.height > 0) {
        input.classList.add('paste-typer-highlight');
        count++;
      }
    });
    
    // Remove highlights after 5 seconds
    setTimeout(() => {
      document.querySelectorAll('.paste-typer-highlight').forEach(el => {
        el.classList.remove('paste-typer-highlight');
      });
    }, 5000);
    
    return count;
  }

  setupKeyboardNavigation() {
    document.addEventListener('keydown', (e) => {
      if (!this.navigationMode) return;
      
      // Prevent default behavior for arrow keys during navigation
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          this.navigateToNext();
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          this.navigateToPrevious();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        this.selectCurrentInput();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.stopInputNavigation();
      }
    }, true); // Use capture phase to ensure we get the event first
  }

  startInputNavigation() {
    const target = targetTracker.getTarget() || document.activeElement;
    this.stopInputNavigation();
    this.availableInputs = this._findNavigationTargets();
    this.selectedInputIndex = this.availableInputs.indexOf(target);
    if (this.selectedInputIndex < 0 && target?.isContentEditable) {
      // Clicks on a rich-text paragraph can be tracked inside its editing host.
      this.availableInputs.forEach((input, index) => {
        if (input.isContentEditable && input.contains(target)) this.selectedInputIndex = index;
      });
    }
    if (this.selectedInputIndex < 0 && this.availableInputs.length) {
      const formFields = this.availableInputs.filter(field => field.form || field.closest('form, [role="form"]'));
      const secondaryRegion = 'nav, aside, search, [role="navigation"], [role="complementary"], [role="search"], [role="banner"]';
      const firstEntryField = formFields.find(field =>
        !field.matches('input[type="search"], [role="searchbox"]') &&
        !field.closest(secondaryRegion) && !field.form?.closest(secondaryRegion));
      // Change only the starting point. Prev and Next still follow page order.
      this.selectedInputIndex = this.availableInputs.indexOf(firstEntryField || formFields[0] || this.availableInputs[0]);
    }
    this.navigationMode = this.availableInputs.length > 0;
    if (this.navigationMode) {
      this.addNavigationStyles();
      this.highlightAllInputs();
      this.highlightSelectedInput();
    }
    return this.availableInputs.length;
  }

  stopInputNavigation() {
    this.navigationMode = false;
    this.selectedInputIndex = -1;
    
    // Remove all highlights
    document.querySelectorAll('.paste-typer-input-available, .paste-typer-input-selected').forEach(el => {
      el.classList.remove('paste-typer-input-available', 'paste-typer-input-selected');
    });
    
    // Remove navigation indicator
    const indicator = document.getElementById('paste-typer-navigation-indicator');
    if (indicator) {
      indicator.remove();
    }
  }

  navigateToNext() {
    if (!this.navigationMode) return false;
    this._refreshNavigationTargets();
    if (!this.availableInputs.length) { this.stopInputNavigation(); return false; }
    this.selectedInputIndex = (this.selectedInputIndex + 1) % this.availableInputs.length;
    this.highlightSelectedInput();
    return true;
  }

  navigateToPrevious() {
    if (!this.navigationMode) return false;
    this._refreshNavigationTargets();
    if (!this.availableInputs.length) { this.stopInputNavigation(); return false; }
    this.selectedInputIndex = this.selectedInputIndex <= 0
      ? this.availableInputs.length - 1 : this.selectedInputIndex - 1;
    this.highlightSelectedInput();
    return true;
  }

  selectCurrentInput() {
    if (!this.navigationMode) return false;
    this._refreshNavigationTargets();
    const selectedInput = this.availableInputs[this.selectedInputIndex];
    if (!selectedInput) {
      this.highlightSelectedInput();
      return false;
    }
    selectedInput.focus();
    // Nested Notion leaves share native focus with the editing root. Put the
    // caret in the chosen leaf only when that root actually received focus;
    // a page handler redirecting focus elsewhere must still fail below.
    const editingRoot = selectedInput.closest('[data-content-editable-root="true"]');
    if (selectedInput.matches('[data-content-editable-leaf="true"]') && document.activeElement === editingRoot &&
        targetTracker.activeElement() !== selectedInput) {
      const range = document.createRange(); range.selectNodeContents(selectedInput); range.collapse(false);
      targetTracker.select(range);
    }
    // A page may remove, disable or redirect focus during its focus handler.
    if (!this._isNavigationTarget(selectedInput) || targetTracker.activeElement() !== selectedInput) {
      this._refreshNavigationTargets();
      this.highlightSelectedInput();
      return false;
    }
    this.targetElement = selectedInput;
    targetTracker.capture(selectedInput);
    this.stopInputNavigation();
    selectedInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
    selectedInput.style.outline = '3px solid #4CAF50';
    selectedInput.style.outlineOffset = '2px';
    setTimeout(() => {
      selectedInput.style.outline = '';
      selectedInput.style.outlineOffset = '';
    }, 2000);
    return true;
  }

  addNavigationStyles() {
    if (!document.getElementById('paste-typer-navigation-style')) {
      const style = document.createElement('style');
      style.id = 'paste-typer-navigation-style';
      style.textContent = `
        .paste-typer-input-available {
          outline: 2px solid #2196F3 !important;
          outline-offset: 2px !important;
          background-color: rgba(33, 150, 243, 0.1) !important;
        }
        
        .paste-typer-input-selected {
          outline: 3px solid #FF5722 !important;
          outline-offset: 2px !important;
          background-color: rgba(255, 87, 34, 0.2) !important;
          box-shadow: 0 0 10px rgba(255, 87, 34, 0.5) !important;
        }
        
        .paste-typer-navigation-indicator {
          position: fixed;
          top: 10px;
          left: 50%;
          transform: translateX(-50%);
          z-index: 10000;
          background: rgba(0, 0, 0, 0.8);
          color: white;
          padding: 10px 15px;
          border-radius: 6px;
          font-family: Arial, sans-serif;
          font-size: 14px;
          box-shadow: 0 4px 12px rgba(0,0,0,0.3);
        }
      `;
      document.head.appendChild(style);
    }
  }

  highlightAllInputs() {
    this.availableInputs.forEach(input => {
      input.classList.add('paste-typer-input-available');
    });
  }

  highlightSelectedInput() {
    // Remove previous selection highlight
    document.querySelectorAll('.paste-typer-input-selected').forEach(el => {
      el.classList.remove('paste-typer-input-selected');
    });
    
    // Add selection highlight to current input
    if (this.selectedInputIndex >= 0 && this.selectedInputIndex < this.availableInputs.length) {
      const selectedInput = this.availableInputs[this.selectedInputIndex];
      selectedInput.classList.add('paste-typer-input-selected');
      
      // Update or create navigation indicator
    }
    this.updateNavigationIndicator();
  }

  updateNavigationIndicator() {
    let indicator = document.getElementById('paste-typer-navigation-indicator');
    
    if (!indicator) {
      indicator = document.createElement('div');
      indicator.id = 'paste-typer-navigation-indicator';
      indicator.className = 'paste-typer-navigation-indicator';
      document.body.appendChild(indicator);
    }
    
    const current = this.selectedInputIndex + 1;
    const total = this.availableInputs.length;
    if (this.selectedInputIndex < 0) {
      indicator.textContent = 'The highlighted field is no longer available. Use Left/Right to choose another field or Esc to exit.';
      return;
    }
    indicator.textContent = `Input ${current}/${total}  ·  Left/Right arrows to navigate  ·  Enter to select  ·  Esc to exit`;
  }

  // 通过原型上的原生 value setter 写入值，避免绕过 React/Vue 的 _valueTracker
  // 导致清空后状态不同步。详见 StandardInputAdapter._setNativeValue。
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

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Initialize the paste typer
const pasteTyper = new PasteTyper();

// Visual "active" indicator, created lazily on first typing so we don't inject
// a DOM node into every page the user visits.
let indicator = null;
let indicatorHideTimer = null;

function showActiveIndicator() {
  // In an editor document (TinyMCE, CKEditor 4 iframes) the body is the user's
  // content, so the label would be saved with it.
  if (!document.body || document.body.isContentEditable || document.designMode === 'on') return;

  if (!indicator) {
    indicator = document.createElement('div');
    indicator.id = 'paste-typer-indicator';
    indicator.style.cssText = `
      position: fixed;
      top: 10px;
      right: 10px;
      z-index: 10000;
      background: #4CAF50;
      color: white;
      padding: 8px 12px;
      border-radius: 4px;
      font-family: Arial, sans-serif;
      font-size: 12px;
      display: none;
      box-shadow: 0 2px 8px rgba(0,0,0,0.2);
    `;
    indicator.textContent = 'Paste Typer Active';
    document.body.appendChild(indicator);
  }

  indicator.style.display = 'block';
  clearTimeout(indicatorHideTimer);
  indicatorHideTimer = setTimeout(() => {
    indicator.style.display = 'none';
  }, 3000);
}

// Show indicator when typing starts
chrome.runtime.onMessage.addListener((request) => {
  if (request.action === 'startTyping') {
    showActiveIndicator();
  }
});
