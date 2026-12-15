importScripts('content/typoRate.js', 'frameRouter.js', 'settings.js');

// Every installation uses the same public link. Never append page or user data.
const SURVEY_URL = 'https://docs.google.com/forms/d/e/1FAIpQLScUSMcjwsqENgNT_7UTTrOK9qDCC8hAjzj4yEua6ZNjcKyEnw/viewform';

if (typeof globalThis.PT_DEBUG === "undefined") {
  globalThis.PT_DEBUG = false;
  globalThis.debug = {
    log: (...a) => { if (globalThis.PT_DEBUG) console.log(...a); },
    warn: (...a) => { if (globalThis.PT_DEBUG) console.warn(...a); }
  };
}

class BackgroundService {
  constructor() {
    this.setupContextMenu();
    chrome.commands.onCommand.addListener((command, tab) => this.handleCommand(command, tab));
  }

  async handleCommand(command, tab) {
    if (command !== 'stop-typing') return;
    try {
      const currentTab = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
      if (!Number.isInteger(currentTab?.id)) return;
      // The router follows the running (including paused) frame even if the
      // user has since selected a different input or closed both control UIs.
      await frameRouter.route(currentTab.id, { action: 'stopTyping' });
    } catch (error) {
      // Restricted/closed tabs and stale receivers must not reject the event
      // callback. The next UI invocation already provides recovery guidance.
      debug.warn('Could not stop typing from shortcut:', error.message);
    }
  }

  setupContextMenu() {
    chrome.runtime.onInstalled.addListener(async () => {
      // onInstalled also fires on reload/update, and the previously registered
      // menu item survives — clear it first to avoid "duplicate id".
      chrome.contextMenus.removeAll(() => {
        chrome.contextMenus.create({
          id: 'pasteTyper',
          title: 'Paste as typed text',
          contexts: ['editable']
        }, () => {
          if (chrome.runtime.lastError) {
            debug.warn('contextMenus.create:', chrome.runtime.lastError.message);
          }
        });
      });
      try {
        await chrome.runtime.setUninstallURL(SURVEY_URL);
      } catch {
        debug.warn('Could not update the uninstall page.');
      }
    });

    chrome.contextMenus.onClicked.addListener(async (info, tab) => {
      if (info.menuItemId !== 'pasteTyper' || !Number.isInteger(tab?.id)) return;
      const tabId = tab.id;
      let text;
      try {
        const [read] = await chrome.scripting.executeScript({
          target: { tabId },
          func: async () => navigator.clipboard.readText()
        });
        text = read?.result;
        if (typeof text !== 'string') throw new Error('Clipboard unavailable');
      } catch {
        return this.reportFailure(tabId, 'Cannot read the clipboard. Open Paste Typer and enter the text there.');
      }
      if (!text) return this.reportFailure(tabId, 'Clipboard is empty. Copy some text and try again.');

      try {
        const { pasteTyperSettings: saved } = await chrome.storage.local.get('pasteTyperSettings');
        const response = await frameRouter.route(tabId, {
          action: 'startTyping', text, targetElement: true, fromContextMenu: true,
          speed: PTTypoRate.normalizeSpeed(saved?.speed),
          typoChance: PTTypoRate.toProbability(saved?.typoChance)
        }, info.frameId);
        if (!response?.success) {
          return this.reportFailure(tabId, 'Could not start typing. Select the field with Navigate in Paste Typer.');
        }
        await this.setActionError(tabId, '');
      } catch {
        return this.reportFailure(tabId, 'Cannot reach the field. Open Paste Typer to check page access.');
      }
    });
  }

  async reportFailure(tabId, message) {
    // Only fixed guidance goes into page DOM. Never expose source text or raw exceptions.
    try {
      const [notice] = await chrome.scripting.executeScript({
        target: { tabId }, args: [message],
        func: hint => {
          if (!document.body || document.body.isContentEditable || document.designMode === 'on') return false;
          const toast = document.createElement('div');
          toast.setAttribute('role', 'alert');
          toast.style.cssText = 'all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;max-width:min(320px,80vw);background:#322139;color:white;padding:12px 16px;border-radius:10px;font:14px/1.45 system-ui;pointer-events:none';
          toast.textContent = 'Paste Typer — ' + hint;
          document.body.append(toast);
          setTimeout(() => toast.remove(), 6000);
          return true;
        }
      });
      if (notice?.result === true) return;
    } catch { /* Restricted pages can still show a toolbar badge. */ }
    await this.setActionError(tabId, message);
  }

  async setActionError(tabId, message) {
    try {
      await chrome.action.setBadgeText({ tabId, text: message ? '!' : '' });
      await chrome.action.setTitle({ tabId, title: message || '' });
    } catch { /* The tab may have closed. */ }
  }
}

// Initialize the background service
const backgroundService = new BackgroundService();
