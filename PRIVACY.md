# Paste Typer — Privacy Policy

_Last updated: 2026-12-31_

Paste Typer is a Chrome extension that types clipboard text character-by-character
into web forms. This policy describes what data the extension handles.

## Data we collect

Typing and field selection run locally. The extension does not send your
clipboard, drafts, form values or browsing history to the developer. If you
choose to answer the separate uninstall survey, the developer receives your
submitted feedback as described below.

## Data the extension accesses locally

The extension only accesses data on your device, only when you actively use it,
and only for the feature you invoke:

- **Clipboard contents** — clicking **Clipboard** or **Load from Clipboard**
  loads the text into the panel. **Remember text** controls whether this
  draft is saved locally. Press **Start** to type it into the destination.
  Choosing **Paste as typed text** from the right-click menu reads the
  clipboard and starts typing immediately without saving it as a draft.
  The destination website can read text entered in its fields.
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
- **Your speed / typo-rate slider settings** — stored in `chrome.storage.local`.
- **The floating UI's last on-screen position** — stored in `chrome.storage.local`.
- **Editable fields on the active tab** — Paste Typer checks available fields and
  displays the selected destination or field count in the popup. Labels and
  other field descriptions stay in the browser.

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
- `clipboardRead` — read text when you use Clipboard or the right-click typing action.

There are no required host permissions. Optional HTTP/HTTPS host permissions allow
you to grant access to an individual embedded editor's site from the popup. The
extension requests the selected site's origin, not access to every site. Granted
access persists until revoked in Chrome's extension settings. Content scripts are
only injected when you invoke the extension on a tab; no automatic site scripts
are registered.

## Uninstalling

Starting with version 1.4.1, Chrome opens an [optional Google Form](https://docs.google.com/forms/d/e/1FAIpQLScUSMcjwsqENgNT_7UTTrOK9qDCC8hAjzj4yEua6ZNjcKyEnw/viewform)
when you uninstall Paste Typer. Everyone receives the same link. The extension
does not add an identifier, the current site, clipboard contents or any other
input to the link. You can close the tab without submitting anything.

Google hosts the form and processes the page request even if you close it.
This can include your IP address, browser details and Google cookies under
[Google's privacy policy](https://policies.google.com/privacy).

If you submit the form, Google Forms and a private linked Google Sheet store
the reason you selected, the submission time, a public website domain if
you chose to type one and any comment you chose to write. Both text questions
are optional. Please leave the domain blank for private sites.
Do not include a full URL, personal details, passwords or clipboard contents
in either answer. The developer receives whatever you type there. The form
does not require sign-in or collect email addresses for the developer.

The developer uses responses to prioritize fixes and understand why people
uninstall. Answers are not published or sold. They remain in Forms and Sheets
until removed from each. There is no automatic expiry. For questions or
deletion requests, use the contact below. The absence of an account identifier
may make it difficult to locate a specific answer.

## Third parties

Google provides aggregate store listing and installation reports to the
developer through Google Analytics for the Chrome Web Store. These reports
cover the store listing. The extension does not report your typing, clipboard
contents or browsing activity to Google Analytics.

The extension contains no analytics, telemetry, advertising SDK or crash reporter.

The optional "Support development" link in the popup opens a Stripe-hosted
payment page in a new tab only if you click it. The extension does not read or
transmit your payment details or any optional message you enter there. Stripe
handles that page under its own privacy policy and terms. If a message field is
enabled, the developer can see messages submitted with completed payments in
Stripe's dashboard.

The optional "Setup help" link in Fill rows opens
[pastetyper.pages.dev](https://pastetyper.pages.dev/setup/), the developer's site
for a paid setup service, in a new tab only if you click it. The link is the same
for everyone and carries only a fixed label saying it came from the extension.
Your file, column names, mapping and the form's address are not included. The
site is hosted by Cloudflare, counts page opens and selected actions without
cookies or visitor profiles, and receives whatever you choose to submit there.
Its own privacy details are on that page.

## Children

The extension is not directed at children under 13.

## Changes

If this policy ever changes, the updated date at the top of this file will be revised.

## Contact

Questions? Open an issue on the extension's repository or email the developer
address listed on the Chrome Web Store listing.
