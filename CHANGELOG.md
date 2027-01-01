# Changelog

## v1.4.3 — 2026-12-31

- Pressing Pause, Stop or Close in the floating panel no longer ends typing with a false "The page changed or rejected the typed text" error. The buttons now leave the cursor in the page field. Clicking the panel's text box or sliders while it types can still interrupt typing. ([#58](https://github.com/ZonaHu/paste-typer/pull/58))
- Link to an optional paid setup service (C$79 once, for one form) from the column-matching step of **Fill rows**. Fill rows stays free. The link is fixed and includes nothing from your file, mapping or page. ([#59](https://github.com/ZonaHu/paste-typer/pull/59))

## v1.4.2 — 2026-12-18

- Find editors that a page loads into a frame by posting a form to it, as Word and PowerPoint on the web do. Paste Typer now offers to allow that frame's site instead of reporting that no field was found. Typing reached a Word document body and a PowerPoint slide title in one live check each. Other Office surfaces are untested. See the [Office validation notes](docs/office-validation.md). ([#6](https://github.com/ZonaHu/paste-typer/issues/6))

## v1.4.1 — 2026-12-14

Check the destination before typing and choose a preset for the task. Existing speed and typo settings are preserved.

- Show the destination and an example in the popup. Ask for a selection when several fields are available. Clear respects the same guard.
- Default to Fast (10 ms, 0% simulated typos). Keep saved settings and offer Human (50 ms, 5%) in both panels.
- Use the saved delay for right-click typing. Explain clipboard and field errors without putting the clipboard contents in a notice.
- Open an optional Google Form on uninstall. Choose one reason and optionally enter a public domain. Closing the page skips feedback.

## v1.4.0 — 2026-12-06

- Import a CSV or TSV with **Fill rows**, map columns to fields once, and fill the next row with one click. Ordinary controls use direct entry. Compatible fields can fall back to character-by-character typing. Review each row before submitting the form. [PR #52](https://github.com/ZonaHu/paste-typer/pull/52)
- Navigate starts in a form when possible and preserves a field you explicitly selected. [PR #51](https://github.com/ZonaHu/paste-typer/pull/51)
- A late settings restore no longer inserts the previous draft into a popup or floating text box you have started editing. [PR #50](https://github.com/ZonaHu/paste-typer/pull/50)

## v1.3.1 — 2026-12-05

- The popup explains how to choose a field before opening Paste Typer or use **Navigate** while keeping a draft in the popup. [PR #47](https://github.com/ZonaHu/paste-typer/pull/47)
- If an update leaves a floating panel open, Paste Typer keeps its draft visible and explains how to continue typing from the popup or save your work and refresh. [PR #48](https://github.com/ZonaHu/paste-typer/pull/48)

## v1.3.0 — 2026-12-05

Rich text, code and terminal editors, fields inside web components, and split phone/date boxes accept typed text.

### 💡 Enhancements
- **Terminals** — Type into xterm.js terminals, with Enter for each newline and no simulated typos, since each key runs as it arrives. A terminal cannot confirm what its program received, so completion says to check the result.
- **Code editors** — Type code literally into Ace and CodeMirror 5, without auto-indent or paired characters, also inside open shadow roots.

### 🧰 Fixes
- **Rich editors** — Type full text, line breaks and typo corrections into Quill 2, Lexical, CKEditor 5, tiptap, ProseMirror, Slate and Draft.js instead of stopping after the first character.
- **Line breaks in tiptap and ProseMirror** — Type each newline as Shift+Enter, a line break inside the same paragraph or list item, so chat boxes that send on Enter never send part of the text. Editors without Shift+Enter stop before the line break with a clear message.
- **Markdown shortcuts** — Keep typing when an editor turns "- ", "1. " or "> " into a list or quote, the same as for a person typing. An editor that drops a space or newline stops typing instead of merging words or lines.
- **Long documents** — Read a rich editor's text once per change, so typing into a long page keeps its speed.
- **Web components** — Type into text fields, rich text and code boxes inside open and closed shadow roots, such as Shoelace `sl-input`, instead of reporting no field or typing into another field.
- **Split fields** — Follow auto-advance caused by the current character, including page-owned input. Manual focus changes, labels, headings and links stop typing instead of sending remaining text to another field. Text longer than a field stops at its limit.
- **Target isolation** — Selecting an unsupported date field or select menu also blocks Start and Clear from the floating panel, including when a previous editor was in another frame.
- **Code-editor focus** — Ace and CodeMirror 5 stop when their input loses focus, while explicit Clear and fields in open web components retain their behavior.
- **Verified rich text** — Detect missing spaces, line breaks, punctuation and emoji. Preserve text outside the edit; recognize smart typography only at the caret. Account for editor-owned line holders without ignoring real newlines.
- **Plain editable boxes** — Type each newline as a line break, as Chrome does, instead of a character that shows as a space.
- **Notion** — Resolve the selected text block inside the page's editing root, navigate between blocks, and preserve literal/blank lines inside formatted text. Clear stays unavailable. Ambiguous explicit zero-width source characters stop with a specific explanation.
- **Google Docs Unicode** — Send complete emoji, combining accents and variation sequences through the document's plain-text paste handler, without reading or changing the system clipboard.
- **Floating controls** — Keep source editing away from host-page keyboard handlers, restore the page caret on Resume, and re-enable Start after Stop.

Validated with 95 Chrome checks against pinned editor releases and 124 Node checks, plus the browser regression matrix. Logged-in Notion and Google Docs were tested with saved/reloaded content, Unicode, selection replacement, native Undo/Redo and session controls; see [the acceptance record](docs/hosted-editor-validation.md). Other hosted sites still need their own acceptance pass. In Quill, a newline is still typed as a line-break character rather than the Enter key.

**Full Changelog**: https://github.com/ZonaHu/paste-typer/compare/v1.2.4...v1.3.0

## v1.2.4 — 2026-12-03

Phone, date and card fields that format as you type accept typed text again, and typing never goes to a field you didn't pick.

### 🧰 Fixes
- **Formatted fields** — Keep typing when the page reformats input (masks, uppercase, dropped separators) the way it would for a person. Letters, digits and passwords still stop on any change. Fixes a regression from 1.2.0.
- **Field choice** — Type into number fields, and report an error for a focused date, select or other unsupported control instead of typing into another field.
- **Length limits** — Stop at a field's `maxlength` with a clear message instead of overfilling it.
- **Editor frames** — Stop inserting the "Paste Typer Active" label into editor documents such as TinyMCE.
- **Typos** — Type single-line fields without simulated typos, so a formatter can't reshape the correction. Multi-line fields, editors and code boxes keep them.
- **Messages** — Show every error message in English.

Validated with 105 Node checks, 13 new Chrome checks for formatted and unsupported fields, and the existing acceptance (159), split-code (25), Unicode, navigation, settings and typo-rate suites. The standard-input, session-state and Monaco Chrome suites stop early in this environment on both main and this change because Chrome restarts the extension worker mid-run.

**Full Changelog**: https://github.com/ZonaHu/paste-typer/compare/v1.2.3...v1.2.4

## v1.2.2 — 2026-11-08

Google Docs accepts typed text again. There was no 1.2.1 release.

### 🧰 Fixes
- **Google Docs** — Route the hidden input iframe to the Docs adapter instead of selecting it as an ordinary editable field, which made Docs reject every character. ([#42](https://github.com/ZonaHu/paste-typer/pull/42))

Validated with 104 Node checks and a disposable Chrome fixture confirming `A中B` reaches the document through the Docs adapter. Live Google Docs acceptance still needs a manual check.

**Full Changelog**: https://github.com/ZonaHu/paste-typer/compare/v1.2.0...v1.2.2

## v1.2.0 — 2026-11-06

Paste Typer fills split verification-code boxes, types in CodeMirror 6 editors, and now verifies that the page actually accepted each character before reporting success.

### 💡 Enhancements
- **Verification codes** — Fill adjacent one-character boxes in order and stop at the group boundary. ([#30](https://github.com/ZonaHu/paste-typer/pull/30))
- **CodeMirror 6** — Type through the selected editor's transaction API, preserving its filters and native Undo history. ([#31](https://github.com/ZonaHu/paste-typer/pull/31))
- **Emergency Stop** — A configurable Chrome shortcut stops the active frame, and an older Clear can no longer erase a new Start. ([#23](https://github.com/ZonaHu/paste-typer/pull/23))
- **Saved source text** — Remember text and Delete saved text behave the same in the popup and the floating panel, including before settings finish loading. ([#22](https://github.com/ZonaHu/paste-typer/pull/22))

### 🧰 Fixes & Housekeeping
- **Accepted text** — Check the settled text and caret before advancing progress, and stop on rejected or redirected edits instead of reporting success. ([#29](https://github.com/ZonaHu/paste-typer/pull/29))
- **Unicode** — Type and delete complete grapheme clusters, and reject malformed surrogate input. ([#28](https://github.com/ZonaHu/paste-typer/pull/28))
- **Typo rate** — Popup, floating controls, storage and the engine share one percentage unit, so a saved 5 means 5%. ([#27](https://github.com/ZonaHu/paste-typer/pull/27))
- **Target selection** — Skip file, hidden, disabled, read-only and non-editable controls when Start or Navigate picks a field. ([#21](https://github.com/ZonaHu/paste-typer/pull/21), [#25](https://github.com/ZonaHu/paste-typer/pull/25), [#26](https://github.com/ZonaHu/paste-typer/pull/26))
- **Notion** — Clear refuses Notion pages and block-based editors, where a synthetic Select All could delete the page title. ([#38](https://github.com/ZonaHu/paste-typer/pull/38))
- **Chrome Web Store pages** — Explain that Chrome blocks extensions there rather than reporting a generic failure. ([#25](https://github.com/ZonaHu/paste-typer/pull/25))
- **Reporting and validation docs** — Site issue template and reproduction guide, an executable unpacked-upgrade regression, and the Word body investigation notes. ([#32](https://github.com/ZonaHu/paste-typer/pull/32), [#33](https://github.com/ZonaHu/paste-typer/pull/33), [#35](https://github.com/ZonaHu/paste-typer/pull/35))

Validated with 100 Node checks plus Chrome suites for ordinary fields, session state, Monaco 0.57 and CodeMirror 6. Refresh already-open pages after updating.

Known follow-ups: ProseMirror ([#5](https://github.com/ZonaHu/paste-typer/issues/5)), Monaco EditContext ([#4](https://github.com/ZonaHu/paste-typer/issues/4)), Office on the web ([#6](https://github.com/ZonaHu/paste-typer/issues/6)) and background-tab reliability ([#14](https://github.com/ZonaHu/paste-typer/issues/14)).

**Full Changelog**: https://github.com/ZonaHu/paste-typer/compare/v1.1.2...v1.2.0

## v1.1.2 — 2026-10-29

Paste Typer no longer requires the browsing-history permission added in 1.1. Existing installations that Chrome already paused may still need to be re-enabled once in the extension manager.

### 🧰 Fixes & Housekeeping
- **Updates and embedded editors** — Discover accessible frames through the existing scripting permission, so future updates do not request `webNavigation`. Per-site access remains available for embedded editors whose iframe URL is visible from an accessible page. ([#18](https://github.com/ZonaHu/paste-typer/pull/18))
- **Connection recovery** — Replace Chrome's raw “Receiving end does not exist” error with steps to refresh the page and re-enable the extension if needed. ([#18](https://github.com/ZonaHu/paste-typer/pull/18))

Validated with 27 unit checks, real Chrome input and floating-panel tests, and a cross-origin Monaco 0.57 editor. An editor nested inside an inaccessible cross-origin iframe may require access to its parent site before it can be discovered.

**Full Changelog**: https://github.com/ZonaHu/paste-typer/compare/v1.1.1...v1.1.2

## v1.1.1 — 2026-10-23

Paste Typer now preserves existing field content when starting a typing session. Place the caret to insert text, or select a range to replace only that text.

### 🧰 Fixes
- **Ordinary fields** — Start no longer clears inputs, textareas, or editable content. Selecting `DEF` in `abcDEFghi` and typing `XYZ` now produces `abcXYZghi`. ([#17](https://github.com/ZonaHu/paste-typer/pull/17))
- **Rich text** — Replace the selected range while preserving surrounding formatting, and keep insertion inside the target field. The explicit **Clear entire field** action still deletes the whole field. ([#17](https://github.com/ZonaHu/paste-typer/pull/17))

Refresh already-open pages after updating. Validated with 27 Node checks and isolated Chrome suites for ordinary fields and Monaco 0.57. Native context-menu UI and real React/Vue applications were not exercised; routing and input notifications were checked.

Known follow-ups: typo-rate conversion, Unicode grapheme handling, accepted-text verification, and background-tab reliability. This GitHub release does not automatically update the Chrome Web Store listing.

**Full Changelog**: https://github.com/ZonaHu/paste-typer/compare/v1.1.0...v1.1.1

## v1.1.0 — 2026-10-22

Paste Typer 1.1.0 adds support for textarea-based Monaco editors inside embedded frames, including zyBooks. Selected editors retain their caret or selection when opening extension controls.

### 💡 Enhancements
- **Embedded editors** — Route input to one selected document, request optional access only for the chosen editor origin, and preserve existing Monaco content and native Undo behavior. Requires Chrome 106+. Monaco must expose its textarea input surface and `window.monaco` API. ([#8](https://github.com/ZonaHu/paste-typer/pull/8))

### 🧰 Fixes & Housekeeping
- **Literal input** — Preserve leading/trailing whitespace, normalize CRLF/CR to LF, and prevent Monaco auto-indent and paired-character completion from altering source code. ([#8](https://github.com/ZonaHu/paste-typer/pull/8))
- **Reliability and isolation** — Surface reported typing failures, improve Stop responsiveness after normal delays, and isolate floating controls from forged page messages and synthetic clicks. Refresh already-open pages after upgrading. ([#8](https://github.com/ZonaHu/paste-typer/pull/8))
- **Clear action** — Rename the button to “Clear entire field” and explain that it deletes existing content. Deletion behavior is unchanged. ([#9](https://github.com/ZonaHu/paste-typer/pull/9))

Known limitations: ordinary fields still clear on Start; typo-rate display/conversion and Unicode grapheme handling need follow-up fixes. Google Docs background-tab behavior is not fixed in this release. The attached ZIP is suitable for unpacked installation or Chrome Web Store upload; a GitHub release does not update the store listing automatically.

**Full Changelog**: https://github.com/ZonaHu/paste-typer/compare/v1.0.7...v1.1.0
