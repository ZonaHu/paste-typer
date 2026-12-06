# Hosted editor validation — PR #46

Tested on 2026-12-05 in logged-in Chrome on macOS, using new private QA pages
and the unpacked PR build. Existing personal documents were not edited. The
hosted fixes changed no permissions, settings schema or runtime dependencies.
The QA package differs from production only in its display name/version label;
the release version is set separately during packaging.

## Reproductions and fixes

| Trigger | Before | After |
|---|---|---|
| Notion focuses its page-sized editing root while the caret is in a text leaf | First character appeared, then verification stopped because the root included title/controls | Target tracking and Navigate resolve individual leaves; title and other blocks remain unchanged |
| Newline in a Notion text block | Enter moved to a new block; Shift+Enter's deferred edit and zero-width holder could be rejected | Shift+Enter stays in the selected block; exact verification waits briefly for the edit and recognizes a final holder, including nested formatting |
| Google Docs receives `😀`, `é`, `👨‍👩‍👧‍👦`, `㊗️` through legacy key events | Characters or parts of graphemes disappeared from the saved document | A single in-memory plain-text paste event carries each complete grapheme, with a task boundary before continuing |
| Resume from floating controls | Focus remained on the button, and the next editor edit was rejected | Resume restores the remembered page target and selection without reinitializing split-field adapter state |
| Stop in the floating panel | Input stopped, but Start could remain disabled | Refresh the authoritative state, enable Start, and continue observing later popup sessions |
| Select-all/type/newline/Backspace in the floating source textarea on Notion | Page keyboard/input handlers intercepted the shadow-retargeted events and edited the Notion body | Editing events stop bubbling at the ShadowRoot, while native textarea defaults and trusted-event checks remain intact |

The failed native `execCommand` experiment for Docs was removed. The final build
does not retry a partly delivered character through a second path.

## Live acceptance

| Check | Notion | Google Docs |
|---|---|---|
| English, Chinese, accents, emoji, combining/ZWJ/variation sequences | Passed | Passed in saved Markdown export |
| Multiple/blank lines and repeated spaces | Passed | Passed in saved Markdown export |
| Selection replacement preserves unrelated text | Exact before/after block comparison passed | Export differed only by replacing the selected `FIXED` prefix with `REVIEWED中文😀` |
| Native Undo/Redo | Changed the body and restored the exact text | Changed the document and restored the same visible content |
| Pause, Resume, Stop | Paused text stayed exact; Resume continued; Stop enabled a new Start | Paused text stayed unchanged while another site was tested; Resume continued; Stop's remaining suffix never appeared in the export |
| Restart after Stop | Source inserted once, without changing existing text or other blocks | Covered by local shared-control regressions |
| Source textarea editing | Native focus verified inside the shadow textarea; select-all, typing, newline and Backspace left every Notion block unchanged | Shared source-event boundary covered locally |
| Clear | Refused; exact title/body comparison unchanged | Refused; final export retained the complete document |
| Save/reload | Exact final block text, including the restart marker, persisted after reload | Full Unicode text persisted after reload; final export matched the expected document exactly |
| Bold text with Unicode and blank lines | Passed in a real formatted Notion block | Not separately exercised |
| Navigate | Enumerated three leaves, retained the chosen block and excluded the page root | Canvas body remains adapter-owned; generic page fields are not a document-body oracle |

Allow the application's save cycle to complete before reloading. An immediate
reload after Notion Redo initially showed an older server revision; the complete
redo subsequently persisted. The final persistence check was a separate reload
after other test work, and matched every block exactly.

## Automated coverage

- 124 Node checks pass, including the existing forged-event/privacy checks.
- 95 pinned-editor compatibility checks pass.
- The 16-suite Chrome matrix passes after the affected suites are rerun on the
  final fixes. Suites cover acceptance, formatted fields, split inputs, Unicode,
  navigation, target selection, settings/privacy, typo rate, Docs routing,
  standard inputs, session state, Stop, upgrades, CodeMirror and Monaco.
- New browser cases cover Notion leaf selection/navigation, deferred line
  breaks, formatted holders, ambiguous source U+200B, source-event isolation,
  floating Resume focus and stopped controls. The Docs fixture models its
  asynchronous paste handler without relying on `preventDefault()`.
- A Stop/restart test now establishes a fresh selection after Stop: a character
  accepted before acknowledgement is valid, and must not be mistaken for a
  leaked continuation. Clear checks its actual empty field/stopped state rather
  than a brief acknowledgement that a shared progress poll can replace.

Run browser suites sequentially with the test-only dependencies documented in
`CONTRIBUTING.md`. Fixtures use disposable profiles; any extra host grants or
Developer mode configuration belong only to those profiles.

## Limits and merge considerations

- Docs and Slides still report **unverified delivery** at runtime. The extension
  has no safe document-model acceptance oracle; a successful fixture or one
  hosted document does not prove every future document/site state will accept it.
- Slides was not live-tested in this pass. Confluence, Salesforce, Sheets,
  Figma and other hosted applications still need their own acceptance runs.
- Notion's `LF + U+200B` tail can represent its empty-line holder or genuine
  zero-width content with identical DOM. Explicit source U+200B at that tail is
  refused before dispatch/progress rather than claimed as delivered. Existing
  source-owned U+200B in that representation cannot be distinguished reliably;
  no general preservation guarantee is made for that ambiguous case.
- Notion's own Markdown shortcuts may transform source text and trigger the
  strict verification guard. Plain text, tested Unicode and the listed line
  breaks passed; arbitrary Markdown transformations are not promised.
- The floating event boundary stops bubble handlers. It cannot suppress host
  window/document capture handlers or repair a site that forcibly steals focus.
  Actual textarea focus and unchanged body text were checked on this Notion build.
- Native Undo groups are owned by the editor; an entire source is not promised
  to be one Undo transaction. No automatic retry rewrites user content.

These checks reduce the observed regression risks; they cannot guarantee that
all sites, browser profiles or future editor versions behave identically.
