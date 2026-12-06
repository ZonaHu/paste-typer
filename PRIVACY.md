# Paste Typer — Privacy Policy

_Last updated: 2026-12-06_

Paste Typer is a Chrome extension that types clipboard text character-by-character
into web forms. This policy describes what data the extension handles.

## Data we collect

**None.** Paste Typer does not collect, transmit, sell, or share any user data.
The extension makes no network requests to any external server.

## Data the extension accesses locally

The extension only accesses data on your device, only when you actively use it,
and only for the feature you invoke:

- **Clipboard contents** — read via `navigator.clipboard.readText()` when you
  click "Load from Clipboard" or use the "Paste as typed text" context menu.
  The clipboard text is placed into the extension's text field and (when you
  press Start) typed into the focused form on the active page. It is never
  sent anywhere else.
- **The text you type into the extension's text field** — stored in
  `chrome.storage.local` while **Remember text** is enabled (the default, preserving
  existing behavior). Turn it off in either the popup or floating UI to delete
  previously saved source and prevent further source-text storage from both UIs.
  New source text remains in the open panel's memory and can still be typed;
  closing/recreating that panel discards it. **Delete saved text** deletes the
  saved source and clears it from open controls without changing Remember text,
  speed, typo rate, or floating position. Neither action erases text already typed
  into a website or stops a running typing session.
- **Fill rows** reads the CSV or TSV file you select. Its rows and current position
  stay in the row window's memory. Clicking **Fill row** sends only that row's mapped
  values to the bound form for entry. Closing the window discards the imported rows.
  Clicking **Use this mapping** saves column names and field identifiers in
  `chrome.storage.local`, under a hash of the page URL and column headers.
  **Forget saved mapping** deletes that mapping. The site receives form values
  as if you had entered them in its fields.
- **Creator Studio** decodes the narration file you choose in its extension window.
  The selected website receives the typed script. Your narration, script, cue and
  current recording stay in memory until you close the window. On the first
  recording, Chrome asks you to choose a tab to share. A temporary marker lets
  Creator verify the shared tab locally. It removes the marker before recording
  the original tab’s visible content, including other information
  on that page, together with your narration. Sharing can stay active for retakes.
  Use **Stop sharing** in Studio or Chrome to end it. The microphone
  and site audio are excluded. Download saves a WebM file on your device.
- **Your speed / typo-rate slider settings** — stored in `chrome.storage.local`.
- **The floating UI's last on-screen position** — stored in `chrome.storage.local`.
- **The currently focused element on the active tab** — read only to know where
  to type and to display a small label in the popup ("Active element: input#search").
  Never transmitted.

All `chrome.storage.local` data lives in your browser profile on your device.
It is not synced to your Google account and not sent to the developer.

The selected tab/frame's document IDs and selection timestamp are kept in
`chrome.storage.session` for the current browser session, so the background worker
can resume routing safely. This does not store editor text or browsing history.
The actual field and native selection remain in the page's content script memory.

## Permissions and why they exist

- `activeTab` — grants temporary access to the focused tab only when you invoke the extension.
- `storage` — persist the settings listed above.
- `contextMenus` — add the right-click "Paste as typed text" menu item on editable fields.
- `scripting` — inspect accessible frames and inject the content script into the active tab on demand when you invoke the extension. The frame URLs and iframe sources are used to find embedded editors; they are not stored as browsing history.
- `clipboardRead` — read the clipboard when you click "Load from Clipboard" so its text can be typed. Read only on that action; never transmitted.

There are no required host permissions. Optional HTTP/HTTPS host permissions allow
you to grant access to an individual embedded editor's site from the popup. The
extension requests the selected site's origin, not access to every site. Granted
access persists until revoked in Chrome's extension settings. Content scripts are
only injected when you invoke the extension on a tab; no automatic site scripts
are registered.

## Third parties

The extension does not include any analytics, telemetry, advertising SDK,
crash reporter, or third-party network call.

The optional "Support development" link in the popup opens a Stripe-hosted
payment page in a new tab only if you click it. The extension does not read or
transmit your payment details or any optional message you enter there. Stripe
handles that page under its own privacy policy and terms. If a message field is
enabled, the developer can see messages submitted with completed payments in
Stripe's dashboard.

## Children

The extension is not directed at children under 13 and does not knowingly
process data from them. Since no data is collected at all, this is moot.

## Changes

If this policy ever changes, the updated date at the top of this file will be revised.

## Contact

Questions? Open an issue on the extension's repository or email the developer
address listed on the Chrome Web Store listing.
