if (typeof globalThis.PT_DEBUG === "undefined") {
  globalThis.PT_DEBUG = false;
  globalThis.debug = {
    log: (...a) => { if (globalThis.PT_DEBUG) console.log(...a); },
    warn: (...a) => { if (globalThis.PT_DEBUG) console.warn(...a); }
  };
}

/**
 * Adapter Manager
 * 
 * 管理适配器的选择和切换
 */

class AdapterManager {
  constructor() {
    this.adapters = [];
    this.registerAdapter(GoogleDocsAdapter);
    this.registerAdapter(SplitCodeInputAdapter);
    this.registerAdapter(StandardInputAdapter);
  }

  registerAdapter(AdapterClass) {
    this.adapters.push(AdapterClass);
  }

  getAdapter(element = targetTracker.getTarget() || document.activeElement) {
    // A remembered specialized editor must not bypass the ordinary-field
    // guard when the user has since selected an unsupported form control.
    const focused = targetTracker.activeElement?.() || document.activeElement;
    if (!targetTracker.isOwnUI?.(focused) && focused?.matches?.('input, textarea, select') &&
        !targetTracker.isEditable(focused)) {
      throw new Error("Paste Typer can't type into this kind of field. Click a text field and try again.");
    }
    if (targetTracker.element && !targetTracker.getTarget()) {
      throw new Error('The selected input is no longer editable. Click another input and try again.');
    }
    if (CodeMirrorAdapter.detect(element)) return new CodeMirrorAdapter();
    if (MonacoAdapter.detect(element)) return new MonacoAdapter();
    if (CodeEditorAdapter.detect(element)) return new CodeEditorAdapter();
    if (XtermAdapter.detect(element)) return new XtermAdapter();
    debug.log('[AdapterManager] Checking adapters...');
    for (const AdapterClass of this.adapters) {
      const adapterName = AdapterClass.name;
      const detected = AdapterClass.detect(element);
      debug.log('[AdapterManager]', adapterName, 'detect():', detected);
      if (detected) {
        debug.log('[AdapterManager] Using adapter:', adapterName);
        return new AdapterClass();
      }
    }
    // Fallback to StandardInputAdapter if no specific adapter is detected
    debug.log('[AdapterManager] No specific adapter detected, using StandardInputAdapter');
    return new StandardInputAdapter();
  }
}

const adapterManager = new AdapterManager();

