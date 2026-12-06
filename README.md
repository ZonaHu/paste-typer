<h1 align="center">
  <img src="icon128.png" width="72" alt="Paste Typer">
  <br>Paste Typer
</h1>

<p align="center">
  <b>Paste into sites that block pasting.</b><br>
  A Chrome extension that types your clipboard out character-by-character, like a human would.
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/ofklpccfpgecjdccbnlmjbndkefgjaid"><img src="https://img.shields.io/badge/Chrome%20Web%20Store-Install-4285F4?logo=googlechrome&logoColor=white" alt="Chrome Web Store"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Manifest-V3-orange.svg" alt="Manifest V3">
  <img src="https://img.shields.io/badge/dependencies-none-brightgreen.svg" alt="No dependencies">
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/ofklpccfpgecjdccbnlmjbndkefgjaid"><b>➡️ Install from the Chrome Web Store</b></a>
</p>

<!-- Demo GIF: record it with docs/RECORDING.md, save as docs/demo.gif, then uncomment this block.
<p align="center">
  <img src="docs/demo.gif" width="640" alt="Paste Typer typing clipboard text into a field that blocks paste">
</p>
-->


---

## Why

Some sites disable paste. Banking portals, exam platforms, government forms, "confirm your email" fields, admin panels that call `preventDefault()` on every paste event. You end up retyping a 40-character password or a long ID by hand.

Paste Typer types it for you. It dispatches synthetic `keydown` / `keypress` / `input` / `keyup` events one character at a time, with human-like timing. Some editors reject these events; browser-trusted keyboard input cannot be created by JavaScript.

## Features

- **Types your clipboard** into any field, character by character
- **Human-like timing** with variable speed and natural pauses
- **Right-click → "Paste as typed text"** on any editable field
- **Adjustable speed and typo rate**
- **Floating in-page UI**, draggable, isolated in a Shadow DOM
- **Shared Start, Pause/Resume, and Stop controls** across the popup and floating UI
- **Google Docs and Slides support** via a canvas-editor adapter
- **Monaco textarea-based editors**, including editors in embedded frames
- **CodeMirror 6 editors**, using editor transactions and native undo history
- **Rich text editors**: Quill 2, Lexical, CKEditor 5, tiptap/ProseMirror, Slate and Draft.js
- **Ace and CodeMirror 5 code editors**, typed literally without auto-indent
- **xterm.js web terminals**, with Enter for each newline
- **Fields inside web components** (open and closed shadow DOM) and split phone/date boxes that move to the next box
- **Creator Studio** records a selected tab with your narration and types an editable script to two timing cues
- **Input navigation mode** to step through editable fields on a page
- **Zero dependencies, zero network requests** — everything runs locally

## Install

**Chrome Web Store (recommended)** — [install here](https://chromewebstore.google.com/detail/ofklpccfpgecjdccbnlmjbndkefgjaid)

**From source**

```bash
git clone https://github.com/ZonaHu/paste-typer.git
```

1. Open `chrome://extensions/`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select the `paste-typer` folder

## Usage

**Popup** — click the field where you want the text to go, then open Paste Typer
from the toolbar. Choose **Clipboard** or enter your text, then click **Start**.
If the popup is already open, use **Navigate**, choose the field, and click
**Select**. You can then start typing without closing the popup.

Start inserts at your caret or replaces only selected text, preserving the rest
of the field. **Clear entire field** explicitly deletes all content in the selected field.
Clear is unavailable in Notion and block-based editors where a page-wide selection
could also delete other blocks or the page title. Use the editor's own selection
and delete controls there.
Start remains unavailable while Clear is working. Stop cancels pending Clear steps
and waits for any edit already dispatched before reporting that it has stopped.

### Creator Studio

On the website you want to film, open Paste Typer and click **Creator · Record a typing take**.

1. Choose a local narration file, such as WAV or MP3. Enter the script and a word or phrase that appears exactly once.
2. Set when the **whole keyword** should be visible and when the **last character** should appear, in seconds from the start of the narration. If the keyword ends the script, set both times to the same value.
3. Click **Pick a field**, then click a visible text box or textarea on the original tab. Creator appends to the field. Keep that tab visible.
4. **Preview** rehearses in the actual field. **Record** opens Chrome’s sharing picker. Choose the original website tab. A brief on-page marker verifies the shared tab and disappears before recording. The WebM contains the target tab’s picture and your full narration, including any audio after typing ends.
5. Edit the script or timing and record again. Creator replaces only the previous take it can still verify. If you edit the field yourself, pick it again to start from its current text. Download a take you want to keep before replacing it or closing the window. The tab stays shared for one-click retakes until you stop sharing or close Studio.

The studio reports both measured times after a take. Browser and editor latency can shift them. This first version supports ordinary text, search, telephone and URL inputs with a text selection, plus textareas. Rich editors, canvases and password fields are outside its scope. Standard typing, Navigate and Fill rows remain free.

### Other typing controls

**Right-click menu** — copy text, right-click the target field, choose "Paste as typed text".

**Stop shortcut** — press **Ctrl+Shift+K** (**Command+Shift+K** on macOS) to
send Stop to the running or paused session in the current tab, including a
permitted embedded editor. The popup and floating panel can both be closed.
Choose or change the binding at `chrome://extensions/shortcuts` if the suggested
key is already in use. It works while Chrome has focus; it does not stop sessions
in other tabs.

**Fill rows** opens a separate window for the current form. Import a CSV or TSV with
a header row, choose a field for each column you want to use, then click **Use this mapping**.
Click **Fill row** once per record and review the form before submitting it yourself.
The button advances after every mapped value matches. If a field changes or rejects
input, the window identifies the column and keeps the current row available for retry.
A mapped empty cell clears its field. Use **Skip this column** to leave a field alone.

The row window supports visible text inputs, textareas, and editable text regions
in the main page. Ordinary inputs take the full value first. A field that rejects
that change can receive individual keystrokes. Password fields and block document
editors are excluded. Use **Stop filling** in the row window or the Stop shortcut
on the form tab to interrupt a row. Keep the row window open while you work. Imported rows stay in its memory, and **Forget
saved mapping** removes the column-to-field mapping stored on this device.

**Floating UI** — open it from the popup when you need the controls to stay visible while you work.

**Support development** — Paste Typer remains free. If it helps you, the optional
link at the bottom of the popup opens a [Stripe-hosted support page](https://buy.stripe.com/eVq7sD6jXcW19Cm90G3oA00)
in a new tab. Payment details are entered on Stripe, never in the extension.

**Typo rate** — the slider is a percentage per eligible character: 5 means a 5%
chance. Earlier labels understated the rate while the typing engine used the
saved value as a percentage. Saved slider values keep that meaning: a saved 5
still means 5%, and the corrected label now shows 5%. The default is 5% in the
popup, floating UI and context menu. Set it to 0 for no simulated typos.
Single-line fields are always typed without typos, so a phone, date or card
formatter on the page can never reshape a correction. Terminals never get
typos either: each key runs as it arrives.
**Text privacy** — turn off **Remember text** in either UI to delete saved source
and keep future text only in that open panel. You can still type it normally.
**Delete saved text** removes saved source without resetting your preferences.
Turning Remember text back on saves only text you enter afterward.

**Embedded editors** — if the editor is hosted on another site, choose its site under
"Allow access to an embedded editor's site" in the popup and click "Allow selected
site". Only that site is requested; you can revoke access in Chrome's extension
settings. Then click inside the editor and reopen the popup, or start from the
floating UI. Monaco input is inserted at the saved caret/selection without clearing
the document. Monaco must expose its editor API as `window.monaco` so the extension
can temporarily suppress automatic indentation and paired characters during each
simulated keystroke, then immediately restore the editor's options. Text still
enters through keyboard/text-input events, not clipboard paste or direct model
edits. Newer Monaco configurations using EditContext rather than a textarea
are not supported yet. Chrome 106 or newer is required.

**Navigate** — starts at the field you last selected, or prefers an input in the page’s main form
when you have not selected a field. Previous and Next follow page order. It skips hidden, disabled, read-only and inert
controls, and lists each rich-text editing area once. If the page changes while
you navigate, unavailable fields are skipped and Select verifies the field again.
Chrome's protected pages, including the Chrome Web Store, cannot be used.
CodeMirror 6 uses the selected editor view's transaction API to insert each
character, preserving its model selection and native undo history. The adapter
requires the standard document-hosted `.cm-editor` / `.cm-content` view metadata;
versions 6.36.2 and 6.41.0 are verified with a local real-editor fixture. If the
view cannot be resolved or rejects the edit, typing stops with an error. No
CodeMirror library is bundled with the extension.

## Supported fields

| Field type | Supported |
|---|---|
| `<input>` (text, email, password, search, url, tel, number) | ✅ |
| Fields that reformat input (phone, date and card masks, auto-uppercase) | ✅ |
| `<textarea>` | ✅ |
| `contenteditable` | ✅ |
| Google Docs / Slides canvas | Keystrokes sent; check the document |
| Monaco textarea-based editor (including permitted iframes) | ✅ |
| CodeMirror 6 (verified 6.36.2 and 6.41.0, including permitted iframes) | ✅ |
| Quill 2, Lexical, CKEditor 5, Slate, Draft.js | ✅ |
| tiptap / ProseMirror | ✅ Each newline is Shift+Enter, a line break in the same paragraph |
| Notion text blocks | ✅ Types into the selected block; newlines stay inside that block. Clear unavailable |
| Ace, CodeMirror 5 | ✅ |
| xterm.js terminal | Keystrokes sent, without simulated typos; check the terminal. Each line runs as a command. Clear unavailable |
| Fields in open or closed shadow DOM (web components) | ✅ Native text fields and ordinary rich text. Ace and CodeMirror 5 support open roots; Monaco and CodeMirror 6 require document roots |
| Split boxes that move focus to the next box (phone, date) | ✅ |

Ordinary inputs, contenteditable fields, and supported Monaco editors verify the
observed text after each simulated input, including immediate event-handler
responses. A detected change or rejection stops typing and retains the source
and failure position. Later page changes cannot be verified by this check.
Google Docs, Slides and terminals do not expose accepted text safely, so their
completion message asks you to check the result. No automatic retry rewrites
your field.

Notion uses a zero-width character (U+200B) to hold a trailing empty line open.
An explicit source U+200B at that tail cannot be distinguished safely from the
placeholder, so typing stops with an explanation before inserting it. Notion's
own Markdown shortcuts can also change source text and trigger the exact-text
guard. Enter those edits directly in Notion.

Google Docs sends multi-code-unit graphemes, such as emoji and combining accents,
through one plain-text paste event per grapheme. This uses only the supplied text;
it does not read or change the system clipboard. Delivery still requires checking
the document. See the [logged-in acceptance results](docs/hosted-editor-validation.md).

## How it works

The content script is injected on demand, only when you invoke the extension. An adapter manager picks the right input adapter for the page, focuses the target field, and types one character at a time, with randomized delays and optional typos. Adapters use keyboard/text-input events or the editor's transaction API as appropriate; CodeMirror transactions are marked as typed input for native undo grouping.

```
manifest.json        MV3 config
background.js        service worker: context menu + clipboard helper
content.js           typing engine, floating-UI host, message handlers
content/
  inputAdapter.js          base adapter interface
  standardInputAdapter.js  <input> / <textarea> / contenteditable
  googleDocsAdapter.js     Google Docs & Slides canvas editor
  monacoAdapter.js         Monaco keyboard/text input with temporary option suppression
  codeMirrorAdapter.js     CodeMirror 6 transactions through a document-scoped bridge
  codeEditorAdapter.js     Ace and CodeMirror 5 literal edits through the same bridge
  xtermAdapter.js          xterm.js terminal keystrokes, delivery unverified
  targetTracker.js         remembers the selected field and native selection
  adapterManager.js        picks the adapter for the page
frameRouter.js             selects and addresses a single permitted frame
popup.html / popup.js              toolbar popup
floating-ui.html / floating-ui.js  floating markup / isolated content-script controller
```

## Privacy

No network requests. No analytics. No accounts.

- The clipboard is read **only** when you click "Load from Clipboard" or use the context menu
- No required host permissions — `activeTab` covers the main site's origin; embedded sites can be allowed individually
- Settings live in `chrome.storage.local` (browser-local, not synced); source text can be excluded with Remember text

Full details in [PRIVACY.md](PRIVACY.md).

<details>
<summary><b>Permissions, explained</b></summary>

| Permission | Why |
|---|---|
| `activeTab` | Access the focused tab only when you invoke the extension |
| `storage` | Save your preferences (text, speed, typo rate, UI position) |
| `contextMenus` | The "Paste as typed text" right-click item |
| `scripting` | Find accessible frames and inject the content script into the active tab on demand |
| `clipboardRead` | Read the clipboard when you click "Load from Clipboard" |

Optional host access is declared for HTTP/HTTPS sites but is requested only for the
individual embedded site you select. Content scripts are still injected on demand;
granting access does not install automatic scripts on that site.

</details>

## Troubleshooting

| Problem | Fix |
|---|---|
| Chrome Web Store | Chrome blocks extensions on the Web Store. Open a regular website, or serve the demo page locally, to use Navigate and typing. |
| Nothing happens | Click into an editable field first, then press Start |
| Extension stopped working after an update | In Chrome's extension manager, re-enable Paste Typer if Chrome paused it for a new permission. Refresh the affected tab, then reopen Paste Typer. |
| "Receiving end does not exist" | Refresh the affected tab and reopen Paste Typer. If it persists, check that Paste Typer is enabled in Chrome's extension manager. |
| Clipboard read fails | The browser needs a user gesture — click "Load from Clipboard" directly |
| Field not detected | Use "Navigate Inputs" to step through editable fields |
| Speed feels wrong | Adjust the slider in the popup or floating UI |

## Contributing

Issues and PRs welcome, especially new site adapters. See [CONTRIBUTING.md](CONTRIBUTING.md).

Found a site where it doesn't work? [Open an issue](https://github.com/ZonaHu/paste-typer/issues/new/choose) with the URL.

## Disclaimer

Built for accessibility and legitimate data entry: password managers that can't autofill, long IDs, forms that block paste for no good reason. Don't use it to break the rules of exam platforms or any site whose terms you've agreed to.

## License

MIT © [ZonaHu](https://github.com/ZonaHu)

---

<p align="center">
  If this saved you from retyping something, a ⭐ helps other people find it.
</p>
