# Office on the web acceptance workflow

Related to [issue #6](https://github.com/ZonaHu/paste-typer/issues/6).
**Word body and PowerPoint slide-title delivery each worked in one live Chrome
run on 2026-12-18**, after frame discovery was fixed and the editor frame's
origin was granted (see "Live Chrome result" below). That is a single
plain-ASCII marker in one layout per app, not a compatibility claim. This runbook records the
observed layout and makes the remaining live checks explicit; it does not add
an Office adapter or claim that a generic contenteditable fixture establishes
support.

## Observed layout

On 2026-11-06 UTC, a new free Microsoft test account successfully opened a blank
Word document in the in-app browser. Its editing document was inside
`iframe#WacFrame_Word_0`. The frame exposed:

- `#WACViewPanel_EditingElement`, a visible contenteditable editing surface;
- a separate document-name contenteditable in the header;
- hidden clipboard, footnote/endnote and accessibility editing elements.

This is one observed Word layout, not an API contract. The in-app browser's
surface used a `Safari` class; Chrome can expose a different input/rendering path.
Do not select an adapter solely by the Office hostname or assume the first
contenteditable is the document body. A successful edit of the document name
is not a successful Word body test.

The reported Outlook first-character loss has not been reproduced. Excel's cell
editor has not been inspected. These are separate surfaces and need their own
observations before sharing an adapter implementation.

## Live Chrome result

On 2026-12-18 UTC the Word body check ran in an isolated Chrome profile
(Chrome 159.0.8154.108, macOS 26.5.1, Paste Typer 1.4.1 loaded unpacked from the
local `dist/paste-typer-v1.4.1-local` build, free Microsoft account, new blank
document).

- Control: `LEFT RIGHT` typed normally into the body, caret placed between the
  space and `RIGHT`. Source `PT-test-483920` on the clipboard.
- Expected body: `LEFT PT-test-483920RIGHT`.
- Actual body: `LEFT RIGHT`. Paste Typer reported `No editable field found.
  Click a text field and try again.` No frame-origin access was requested.
- The document name, toolbar search and caret position were unchanged. Nothing
  was typed anywhere, so persistence and Undo/Redo were not exercised.

Cause, as observed in the page:

- The top document is `https://word.cloud.microsoft` and contains no editable
  element. Focus sits on `iframe#WacFrame_Word_0`.
- That frame is not loaded from a `src` URL. A `form[target="WacFrame_Word_0"]`
  posts to `https://word-edit.officeapps.live.com`, and the frame's `allow`
  attribute names the same origin. The frame document is cross-origin to the top
  page.
- At the time of the run, `FrameRouter` learned about cross-origin frames only
  from `iframe[src]` URLs. This frame's `src` does not carry the editor origin,
  so `word-edit.officeapps.live.com` never reached `missingOrigins`, the user
  was never asked to grant it, and `activeTab` alone does not reach the frame.
  Only the top document was searched, and it has no field.

So the first failure was frame discovery, not keystroke delivery. Frame
discovery now also reads the action of a form that targets a frame on the page
by name.

### Rerun with the frame-discovery fix

Same profile, document and marker, with the fixed `frameRouter.js` copied into
the loaded build and the extension reloaded.

- Paste Typer was granted `https://word-edit.officeapps.live.com/*` and no other
  host.
- First body line after Start: `LEFT PT-test-483920RIGHT`, exactly as expected.
- Undo: Cmd+Z removed text in Word's own steps (the first removed `483920`);
  Cmd+Y restored it. The typed text is in Word's undo history.
- Persistence: Word showed "Saved"; after leaving and reopening the document the
  body was unchanged.
- The document name and toolbar search were unchanged.

After the run the body also held two empty paragraphs and a line
`PT-test-483920PT-test-483920` below the first line. The tester reported
pressing Start three times, which matches the three markers in the document:
one per Start, none duplicated. Only the first Start had a controlled caret, so
only the first line counts as a checked result. A clean single-Start repeat is
still worth doing.

Not yet checked in Word: a selected-range replacement, the floating panel, Stop
during a long source, punctuation, a newline, a Unicode grapheme, a non-zero
typo rate, and Clear.

### PowerPoint slide title

Same profile and build, new blank presentation, one Start.

- Layout: top document `https://powerpoint.cloud.microsoft` has no editable
  element; the editor is in `iframe#WacFrame_PowerPoint_0`, loaded by a form
  post to `https://powerpoint.officeapps.live.com`. Same pattern as Word, so the
  same discovery fix applies.
- Control: `LEFT RIGHT` typed normally into the slide 1 title, caret between
  the space and `RIGHT`.
- Paste Typer was additionally granted
  `https://powerpoint.officeapps.live.com/*`.
- Title after one Start: `LEFT PT-test-483920RIGHT`, exactly as expected. The
  slide thumbnail showed the same text.
- Undo: one Cmd+Z removed the last two characters; Cmd+Y restored them.
- Persistence: after the save indicator settled, leaving and reopening the
  presentation showed the same title.

Not yet checked in PowerPoint: body or subtitle placeholders, a text box that
is selected but not in edit mode, speaker notes, a selected-range replacement,
the floating panel, Stop, punctuation, a newline, a Unicode grapheme, a non-zero
typo rate, and Clear.

## Prepare an isolated live test

1. Load Paste Typer unpacked in a disposable Chrome profile, record the extension
   and Chrome/OS versions, and use free test accounts. Keep passwords in the
   provider sign-in UI; never put credentials, cookies or private document URLs
   in a test fixture or public issue.
2. Open a blank Word document and type `LEFT RIGHT` normally into its body as a
   control. Click between the space and `RIGHT` so the initial caret is known.
3. Copy harmless source `PT-test-483920`. Set typo rate to zero and select a
   deterministic speed. Open the popup, grant only any explicitly requested
   editor-frame origin, and record any refusal/error. The document title,
   toolbar search and unrelated document must remain unchanged.
4. Start typing. Expected body: `LEFT PT-test-483920RIGHT`. Record exact actual
   body text and progress/error, rather than treating a successful message or
   an invisible editing-surface value as accepted document text.
5. Wait for save, click elsewhere, return and reload. The body text must persist.
   Verify Undo/Redo and a selected-range replacement with a second harmless
   marker. Repeat with the floating panel; check Stop during a long source.
6. Repeat in an unsent Outlook test draft and an Excel test workbook. Include the
   very first character, a selected range, punctuation, a newline and a complete
   Unicode grapheme. Record literal-tab behavior separately from focus movement.

Use a new disposable document/draft/workbook for destructive Clear testing.
Do not send Outlook mail. Do not use a real password or verification-code field
as the test target.

## Current acceptance matrix

| Surface | Setup/control | Extension delivery | Persistence / Undo | Status |
| --- | --- | --- | --- | --- |
| Word document body | Control text and caret set in Chrome 159 | Marker typed at the caret after granting the editor frame origin; three Starts gave three markers | Persisted after reopen; Undo/Redo worked | One passing run with the discovery fix; needs a clean repeat and the remaining checks |
| Outlook unsent body | Free test mailbox created | Pending, including first character | Pending | Needs a reproducible affected layout |
| Excel cell editor | Pending | Pending | Pending | No compatibility claim |
| PowerPoint slide title | Control text and caret set in Chrome 159 | Marker typed at the caret after granting the editor frame origin; one Start | Persisted after reopen; Undo/Redo worked | One passing run with the discovery fix; remaining checks pending |

The isolated profile is a separate Chrome user-data directory with Paste Typer
loaded unpacked and its own sign-ins. An earlier attempt on 2026-11-06 stopped
because browser control was bound to a different profile. Signing in to an
in-app browser does not establish sign-in or extension availability in another
Chrome profile.

When a failure is reproduced, capture only the harmless marker, expected/actual
body text, invocation, frame-origin access and error. Inspect the real input
pipeline before implementing a narrowly detected adapter. Avoid direct canvas
DOM edits, hidden-input success checks, broad host permissions, forced focus
fallbacks and retries that could duplicate a partly accepted edit.
