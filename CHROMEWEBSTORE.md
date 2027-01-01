# Chrome Web Store listing — Paste Typer

> Updated December 31, 2026 for the 1.4.3 submission. Verify dashboard-only fields before publishing.

## Store listing

**Extension name:** Paste Typer

**Short description:** Types clipboard text character by character into web forms, including fields that block paste.

**Detailed description:**

Paste Typer helps you enter copied text into web forms that do not accept paste.

1. Click the field you want to fill on the website.
2. Open Paste Typer. Check the destination shown at the top.
3. Click Clipboard or enter your text, then press Start.

Already in the popup? Use Navigate, then Select to choose a field without closing your draft. You can also right-click a field and choose “Paste as typed text”.

Fast starts at 10 ms with simulated mistakes off. Human adds pauses and simulated corrections in supported editors. You can adjust both sliders, pause or stop, or keep the floating panel open.

Paste Typer simulates typing. Some sites reject simulated input. Try a short sample first and check the result, especially in Google Docs, Slides and terminals.

For repeated entry, open Fill rows, import a CSV or TSV, and match its columns to fields on your form. Click once per row and review the result before submitting. The imported rows stay in the extension window until you close it. Fill rows is free. If you want help matching one form, an optional link opens a paid setup service (C$79 once).

Your text and settings stay in your browser. The extension has no analytics or ads. Paste Typer is free. An optional support link opens a Stripe-hosted payment page for SOLA SPIN. Stripe handles payments and optional feature-request messages.

When you uninstall, Chrome opens an optional Google Form. You can close it or share one reason and, if you wish, a public website domain and a short comment. The extension never fills in a site address or clipboard text. The form does not require sign-in or collect your email address.

For help or to report a bug: https://github.com/ZonaHu/paste-typer/issues

**Category:** Tools (current public listing)

**Single purpose:** Enter user-selected text into fields on the current page.

**Primary language:** English

## Graphics and assets

| Asset | Status |
| --- | --- |
| Store icon | `icon128.png`, 128×128 PNG |
| Store screenshot | `dist/store-1.4.1/floating-demo.png` (1280 × 800). Floating panel typing a sample reference code in a local demo form. Review existing dashboard assets for outdated popup screenshots. |

## Permissions justification

| Permission | Reason |
| --- | --- |
| `activeTab` | Access the active page when the user invokes typing or navigation. |
| `storage` | Save local typing settings, optional remembered text, field mappings, and floating-panel position. |
| `contextMenus` | Offer the “Paste as typed text” right-click action. |
| `scripting` | Insert the typing controls into the selected page and accessible editor frames on demand. |
| `clipboardRead` | Read text only when the user chooses the clipboard action. |
| Optional HTTP/HTTPS origins | Let the user grant access to a specific embedded editor's site. |

The support and setup help links add no extension permissions.

## Privacy and data use

Remembered source text and preferences stay in browser-local storage. The extension supplies Chrome with one static Google Forms URL for uninstall feedback. No browsing history, clipboard contents or identifiers are appended. Google handles the page request on opening. Submitted reasons, optional manually entered domains, optional free-text comments and timestamps are available to the developer in Google Forms and a private linked Google Sheet. The optional support link opens Stripe's site, where Stripe collects payment details and any optional message under its own terms. The optional Setup help link in Fill rows opens the developer's site at pastetyper.pages.dev with a fixed source label and no file, mapping or page data. See [PRIVACY.md](PRIVACY.md).

**Data use certifications:** Data is not sold, used for unrelated purposes, or used for creditworthiness or lending.

**Privacy policy URL:** https://github.com/ZonaHu/paste-typer/blob/main/PRIVACY.md

## Distribution and developer info

**Visibility and regions:** Verify current dashboard settings; this change does not alter them.

**Publisher name:** Verify current dashboard value before submission.

**Contact email:** zuomiao.hu@gmail.com (current public listing)

**Support URL:** https://github.com/ZonaHu/paste-typer/issues

**Homepage URL:** https://github.com/ZonaHu/paste-typer

## Version history

| Version | Date | Change | Status |
| --- | --- | --- | --- |
| 1.2.3 | 2026-11-23 | Optional support link in popup; Stripe disclosure | Draft |
| 1.2.4 | 2026-12-03 | Formatted fields accept typing again; no typing into an unselected field | Draft |
| 1.3.0 | 2026-12-05 | Rich/code/terminal editors; Notion text blocks; Docs Unicode; floating input and control fixes | Package prepared for the existing listing |
| 1.3.1 | 2026-12-05 | Clearer field selection and recovery for an open floating panel after an update | Package prepared for the existing listing |
| 1.4.0 | 2026-12-06 | One-click row entry, form-first navigation and draft recovery fixes | Package prepared for the existing listing |
| 1.4.1 | 2026-12-14 | Target preview, first-use example, safer field selection, presets, right-click feedback and optional uninstall survey | Package prepared for the existing listing |
| 1.4.2 | 2026-12-18 | Find editors in form-posted frames (Word and PowerPoint on the web) | Package prepared for the existing listing |
| 1.4.3 | 2026-12-31 | Floating controls no longer cause a false rejection error; optional paid setup help link in Fill rows | Package prepared for the existing listing |

## 1.4.3 update notes

Pressing Pause, Stop or Close in the floating panel no longer ends typing with a false error saying the page rejected the text.

Fill rows stays free. Its column-matching step now has an optional link to a paid setup service (C$79 once, for one form). The link opens the developer's site only when clicked and includes nothing from the user's file, mapping or page.

No new permissions. Publish the matching privacy policy and paste the updated description before submission.

## 1.4.2 update notes

Paste Typer now finds editors that a page loads by posting a form into a frame, as Word and PowerPoint on the web do, and offers to allow that frame's site. No new permissions: access still uses the existing optional host permission, requested per site.

## 1.4.1 update notes

Check your destination before typing. Choose a field with Navigate and Select when several are available. Fast starts with simulated typos off. Human and the sliders let you adjust the pace. Right-click typing uses the saved delay and gives guidance when it cannot start.

No new permissions. Chrome opens the [optional survey](https://docs.google.com/forms/d/e/1FAIpQLScUSMcjwsqENgNT_7UTTrOK9qDCC8hAjzj4yEua6ZNjcKyEnw/viewform) on uninstall. Google Analytics for the Chrome Web Store reports aggregate store activity separately from the extension.

Use the [verified versioned ZIP](docs/releases/v1.4.1-validation.md) for review. The root-level ZIP is obsolete. Publish the matching privacy policy and verify dashboard disclosures before submission.

## 1.4.0 update notes

CSV/TSV row entry reuses the existing permissions. Only column names and field identifiers are saved locally when a user saves a mapping. Closing the row window discards the imported rows.

## 1.3.1 update notes

The popup explains how to select a field while keeping your draft open. If a
floating panel was open during an update, you can copy its draft into the popup
or save your work and refresh the page to open a new floating panel.

## 1.3.0 update notes

Improved typing in rich text, code and terminal editors, web components and split
fields. Fixed Notion text-block targeting and line breaks, Google Docs emoji and
combining-character loss, and floating-panel source editing, Resume and Stop.
No new extension permissions are requested; saved source text and preferences
retain their existing format.

Google Docs still asks users to check delivered text.
Notion stops explicitly at ambiguous trailing zero-width source characters and
may stop when its own Markdown shortcuts change source text. See
[the hosted-editor validation record](docs/hosted-editor-validation.md).

## Review notes

The support link is voluntary, appears only at the bottom of the popup, and does not unlock features. No new permission, external script, or background request is added. The public page currently shows merchant **SOLA SPIN**, product **paste-typer**, a fixed **$1.00** amount, and an optional “What feature would you like to see?” text field. No payment was submitted during verification.
