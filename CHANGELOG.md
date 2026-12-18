# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.1.4] — 2026-12-18

### Changed

- Typing in large documents is faster: an edit now refreshes only the parts of the live preview it can affect.

### Fixed

- A file opened while the saved tabs were still loading no longer disappears from File > Recent.
- The File > Recent submenu stays open when the mouse moves slowly from Recent into it.

## [2.1.3] — 2026-12-17

### Changed

- Updated Electron to 45.7, the markdown converter (marked) to 18.4 and smaller libraries.

### Fixed

- Links to headings like `[Lists](#lists)` inside a table now jump to the heading on Ctrl/Cmd+click, as they already did outside tables.

### Security

- Updated the version parser used by the auto-updater, and the archive and process libraries used to build the app, to versions without known vulnerabilities.

## [2.1.2] — 2026-12-01

### Changed

- Export, PDF and Print use the newer markdown converter (marked 18), which fixes several edge cases in lists, code fences and block quotes. Links in angle brackets and callouts export the same as the editor shows them.

## [2.1.1] — 2026-12-01

### Changed

- Updated React to 19.3, the CodeMirror editor view to 6.44, DOMPurify to 3.5.0 (security fixes) and smaller libraries. No change in how the app looks or behaves.

## [2.1.0] — 2026-12-01

### Added

- Links to headings like `[Lists](#lists)` now work: Ctrl/Cmd+click jumps to the heading in the editor, and exported HTML, PDF and Print jump too.
- `<details>` blocks are now collapsible in the editor: click the chevron to fold or unfold them, and `<details open>` starts open.

### Changed

- Moving the cursor in a large document is much faster: the editor now redraws only the blocks the cursor leaves and enters, instead of the whole document.
- Typing in a large document is faster: the previews for math, footnotes, callouts, diagrams, emoji, sub/superscript and inline HTML now share one pass over the document per edit instead of each making their own.

### Fixed

- Relative links like `notes.md` no longer log a false "unsafe link" warning on Ctrl+click, and the hover now says what a link does: open, jump to a heading, or relative (opens only in exported files).
- Code-block comments, numbers and property names are now readable in dark mode, and comments in light mode.
- Links in angle brackets like `<https://example.com>` now show as links in the editor and open with Ctrl/Cmd+click, as they already did in tables and export.
- Print and PDF export now show the content of a closed `<details>` block instead of printing it closed and hiding it.
- Named entities like `&eacute;`, `&frac12;` and `&hellip;` now show the real character in the editor body and in table cells, as they already did in export. Before, only seven names did.
- A link whose text contains brackets, like `[a [b] c](url)`, now shows as one link in the editor.

## [2.0.1] — 2026-11-24

### Fixed

- Named entities like `&eacute;` in an `<abbr title>` tooltip and in link destinations now show the real character in the editor, as they already did in export.
- Link destinations in the editor now match export: `<...>` destinations (including reference definitions) lose their brackets, entities like `&amp;` are decoded, and `<a@b.test>` in a table cell links to `mailto:`. Ctrl+click opens the same address.
- Link text outside tables now shows subscript, superscript, emoji, inline math, footnote references and highlight formatted, as it already did inside table cells.
- Text after a footnote-like `[^1]:` in the middle of a line (`a[^1]:x`) is no longer dropped from HTML export, PDF export and Print; same for `$$` in the middle of a line.
- Print and PDF export: the title is no longer drawn over the text on every page, pages are numbered "Page N of M" in the desktop app and Chromium browsers (Firefox prints without numbers), and the progress message no longer appears in exported PDFs.
- Export to PDF works for long documents, keeps the text selectable and makes a far smaller file (desktop). In the web version it opens the browser print dialog (choose Save as PDF) instead of downloading a file.
- Chemistry arrows and bonds (`\ce{2H2 + O2 -> 2H2O}`) draw correctly instead of showing an empty box.
- A Mermaid flowchart with a `click` line keeps the clickable node in place; the link itself stays disabled.
- Links in tables use the app's link colour, readable in dark mode.
- A callout with a custom title shows it in the same bold style as a default title, with a gap after the icon.
- A line starting with a callout or a nested quote or list (`> [!note] שלום`, `> - שלום`) now reads right to left when its text is Hebrew or Arabic.
- The footnote hover shows the note's bold, italic, code and links formatted instead of raw markdown.
- A file that starts with front matter is named after its first line below the front matter, not `---`, in its tab and as the default export file name.
- A hidden `[comment]: # (…)` or link definition on a line of its own no longer leaves an empty row in the editor.
- HTML export, PDF export and Print now show `==highlights==` as highlighted text instead of the raw `==` marks, keep table column alignment (`:---:`, `---:`), draw table borders, and right-align Hebrew and Arabic paragraphs.
- Ticking a task checkbox inside a blockquote or callout (`> - [ ] task`), or on a `+ [ ]` or `1. [ ]` item, now changes the file. Before, the box looked ticked but the file kept `[ ]`, so the tick was lost.
- A task checkbox can be ticked with Space or a screen reader, not only with the mouse.
- Inline math such as `$E = mc^2$` shows the whole formula again, in the editor, in table cells and in HTML export, PDF export and Print. Before, it showed only the part before the first `=` or other operator.
- A plain click on a link inside a table no longer opens it. It puts the cursor in the table, the same as outside tables; Ctrl+click (Cmd+click on macOS) opens the link.

## [2.0.0] — 2026-11-19

### Added

- Settings › About has a "What's new in vX" section that shows the changes in the version you are running.
- Update progress: after you choose Download Now, the status bar shows "Downloading update 42%" and the taskbar icon fills as the update downloads.
- Settings › About has an update button: Check for updates, Update to vX, Downloading… N%, Restart to update, or Up to date. Checking from Settings shows the offer on the button instead of a pop-up.
- Footnotes: `[^1]` references with a `[^1]: note` definition, and inline `^[note]`, show as numbered superscripts in the editor. Hover a number to read the note; Ctrl+click jumps between the reference and the note. Put the cursor on a reference to edit it. The numbers, and the notes at the end of the document, appear in HTML export, PDF export and Print.
- Callouts: a blockquote that starts with `[!note]`, `[!warning]`, `[!tip]` or another Obsidian type (GitHub's `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` and `[!CAUTION]` too) shows as a coloured box with an icon and title, in the editor, HTML export, PDF export and Print. Add a title after the type (`> [!warning] Back up first`). Write `-` after the type to start a callout folded, or `+` to start it open; click the arrow on its header to fold or unfold it. Folding only changes what you see on screen and is never saved. HTML export keeps the folds; PDF export and Print open them all.
- Mermaid diagrams: a `mermaid` code fence shows as a flowchart, sequence diagram or other Mermaid diagram when the cursor is outside it. Click the diagram, or move the cursor into the block, to edit the source. Diagrams follow the app's light or dark theme and work offline. HTML export, PDF export and Print draw them in the light theme. A syntax error shows Mermaid's message in place of the diagram.
- Front matter: a YAML block at the top of a file (between two `---` lines) shows as a Properties box with one row per key, when the cursor is outside it. Click the box to edit the raw YAML. HTML export, PDF export and Print leave it out.
- Subscript and superscript: `H~2~O` and `x^2^` show as subscript and superscript. Put the cursor on one to see the raw marks. HTML export, PDF export and Print show them too. Use `\ ` for a space inside.
- Safe HTML tags: `<kbd>`, `<mark>`, `<u>`, `<ins>`, `<small>`, `<abbr title="…">`, `<sub>`, `<sup>` and `<span>` render in the editor, and `<details>`, `<summary>`, `<div>`, `<br>` and those tags survive HTML export, PDF export and Print. Export strips attributes such as `style`, `id` and `on…`; the editor applies none except the `abbr` title. `<details>` stays as source in the editor.
- Emoji shortcodes: `:smile:`, `:+1:` and `:tada:` show as emoji when the cursor is outside them, and HTML export, PDF export and Print write the emoji character. GitHub's names are supported, about 1,900 including aliases. Unknown names stay as typed.
- Settings › Data Management shows where your saved tabs are stored and how much space they take, with an Open folder button (desktop app). The web version shows the storage the browser reports for the site.

### Changed

- Moving the cursor in large documents with math or footnotes no longer re-reads the whole document; only an edit does.
- A single `~text~` now exports as subscript instead of strikethrough. Use `~~text~~` for strikethrough.

### Fixed

- Restart to update now closes every window through the usual save step first, so unsaved tabs are saved before the installer runs. Choosing Keep editing on a window with unsaved changes cancels the restart.
- Table cells in the editor now render math, subscript and superscript, emoji, footnote numbers and highlight. Before, they showed the raw text, while export already rendered it.
- Links in table cells now open in a new tab, and only web and email links are clickable, the same as outside tables.
- Windows file associations now register under the app's own type names (`NotepadFlux.Markdown`, `NotepadFlux.Text`) with a quoted program path, so another app can't overwrite them and, from now on, uninstalling Notepad Flux won't remove another app's "Markdown" or "Text" type.
- Clicking in a large document right after switching to it from a scrolled tab no longer throws an editor error. A tab you switch to now starts at the top unless it has its own saved scroll position.
- Keyboard shortcuts (Ctrl+S, Ctrl+N, Ctrl+O, Ctrl+W, Ctrl+F, Ctrl+H, Ctrl+G, Ctrl+P) now work on any keyboard layout, such as Hebrew, and with Caps Lock on. Ctrl+Shift+N opens a new window as the menu says. AltGr and Ctrl+Alt combinations no longer trigger shortcuts while typing, holding Ctrl+N or Ctrl+W no longer opens or closes a run of tabs, and F5 inserts the date only without other modifier keys.

## [1.6.0] — 2026-11-16

### Added

- Math: `$…$` inline and `$$…$$` display formulas render with MathJax (the engine Obsidian uses), in the editor and in HTML export, PDF export and Print. Put the cursor in a formula or click it to edit the TeX; a `$$` block shows a live preview below while you edit it. `$5 and $10` stays plain text.

### Fixed

- Reference images (`![alt][id]`) near the top of a large file now render once the whole file has loaded, even when their definition sits at the end. Before, they stayed as raw text until you typed, clicked or scrolled.
- Closing a window right after it took over saving from a closed window now waits for the takeover to finish and saves your tabs, instead of closing without saving.

### Changed

- Updated the build toolchain (Vite 8) and dependencies, including lucide-react 1.x and jsdom 31.

## [1.5.0] — 2026-11-16

### Security
- **Desktop:** Updated Electron from 40 (no longer receiving security fixes) to 45.

### Breaking Changes
- **Windows:** 32-bit (ia32) Windows is no longer supported, because Electron no longer builds for it. A 32-bit install stays on 1.4.4: its automatic update to this version will fail and leave 1.4.4 in place.

### Bug Fixes
- **Session:** Closing a window while saved tabs were still loading (for example right after startup, while the system keyring was slow to answer) no longer loses what you typed in the meantime. The same applies when the last other window closes and this window takes over the session.
- **Desktop:** Closing a window no longer gives up on saving your tabs after 3 seconds. A slow save shows "Saving your tabs…" and the window waits for it. If saving is still not done after 15 seconds, Notepad Flux asks whether to keep waiting or close without saving.

## [1.4.4] — 2026-11-15

### Security
- **Dependencies:** Updated DOMPurify to 3.4.18, which fixes several published advisories. Notepad Flux's sanitizer doesn't use any of the affected options, so it was not exposed. Also updated `fflate` (used by PDF export), React, CodeMirror and the build plugin to their latest patch releases.

## [1.4.3] — 2026-11-15

### Security
- **Desktop:** The encryption key for saved tabs is no longer kept in plain text. Once it is stored in the system keyring and read back on a later launch, the plain-text copy is deleted. On Linux setups without a real keyring (`basic_text`) the plain-text copy is kept, since it is the only way to recover the tabs there.

### Bug Fixes
- **Session:** If the system keyring is locked, saved tabs are no longer overwritten or deleted, and no new key replaces the old one. The app opens with a warning, leaves the saved tabs untouched on disk, and loads them on the next launch after the keyring is unlocked.

## [1.4.2] — 2026-11-12

### Bug Fixes
- **Tabs:** The close button is shown in full next to the "file moved or deleted" mark (it was cut in half on hover).

## [1.4.1] — 2026-11-12

### Features
- **Desktop:** Open files with Notepad Flux from the file manager ("Open With", or as the default app for `.md` and `.txt`) or from a terminal (`notepad-flux notes.md`). If the app is already running, the file opens as a tab in the existing window. The installers register the app for Markdown and text files.

### Bug Fixes
- **Tabs:** Opening a file that is already open (File > Open, Recent Files, drag-drop or from the OS) switches to its tab instead of opening a second copy. Unsaved edits in that tab are kept.
- **Open dialog:** Shows Markdown and text files together by default (it showed only Markdown until you switched the filter).

## [1.4.0] — 2026-11-12

### Bug Fixes
- **Live Preview:** Stop rendering markdown inside ` ```markdown ` / ` ```md ` code fences.
- **Live Preview:** Recognise the GFM uppercase `[X]` task checkbox as checked.
- **Live Preview:** Render backslash escapes (`\*`, `\_`, …) and HTML entities (`&amp;amp;`, `&amp;#39;`, …) as their literal character.
- **Live Preview:** Hide the angle brackets of `<https://…>` autolinks.
- **Live Preview:** Strip the `"title"` from image and table-cell link URLs so titled images load.
- **Live Preview — tables:** Honour column alignment (`:--`, `:-:`, `--:`), render tables nested in a blockquote, and treat `\|` in a cell as a literal pipe.
- **Live Preview — headings & lists:** Hide the trailing `##` of a closed ATX heading and the `===`/`---` underline of a setext heading; renumber `1.`/`1.`/`1.` ordered lists to `1.`/`2.`/`3.`; indent nested `> >` blockquotes.
- **Live Preview — links:** Resolve reference-style links and images (`[text][id]`, `[id]`, `![alt][id]`, `[id]: url` definitions) and render `[![alt](img)](url)` as a clickable image.
- **Live Preview — images:** Fix a crash that stopped **all** images from rendering when a reference-style image appeared before an inline image (decoration ranges are now sorted before being applied).
- **Live Preview — blockquotes:** Show one vertical bar per nesting level so `> >` / `> > >` quotes read as nested (previously a single bar with extra indent).
- **Desktop:** Set an explicit window `backgroundColor` (dark/light aware) to remove the white flash on launch and the light window frame in dark mode; only apply the Windows-only `mica` / title-bar-overlay chrome on Windows.
- **Desktop:** Keep the native window controls (minimise / maximise / close) on Linux and macOS — `titleBarStyle: 'hidden'` is now Windows-only, where the overlay draws replacements.

- **Desktop:** Fix the preload bridge, which failed to load in every packaged build — file open/save now go through the validated IPC path and the encryption key uses the OS keychain (`safeStorage`).
- **Desktop:** Files you opened, saved or dropped stay accessible after a relaunch, so restored tabs and recent files can be saved and opened without picking them again. The main process keeps this list, and the page can no longer grant itself access to a path.
- **Desktop:** Closing the window waits (up to 3 s) until the session is saved, so edits typed just before closing are not lost.
- **Desktop:** Closing the first window no longer quits the app and throws away the other windows' unsaved text. The app stays open until the last window closes; a remaining window takes over the saved session and keeps both its own tabs and every saved tab. File > Exit still closes all windows.
- **Editor:** Dragging selected text inside the editor, or dropping text from another app, works again (only file drops open tabs).
- **Save As:** Keeps the file's line ending (CRLF) and BOM, the same as Save.
- **Recent files:** A binary or permission failure now shows its reason and keeps the recent entry. Only a missing file offers "Locate…".
- **Live Preview:** A reference link with no matching definition (`[text][nope]`, `[word]`) now shows as literal text; an inline image after a reference image on the same line renders correctly.
- **Desktop:** Refuse binary files with a clear message instead of opening them as garbled text; failed opens and saves now say why.
- **Desktop:** Open/Save dialogs offer Text and All Files filters, remember the last folder, and are parented to the app window.
- **Desktop:** The window closes when a tab has unsaved changes (the session keeps them); a secondary window asks before discarding.
- **Desktop:** Show the dock/taskbar icon on Linux.
- **Editor:** Correct caret movement and selection across mixed right-to-left / left-to-right lines.
- **Session:** A restored tab whose file was moved or deleted is marked, and its next save opens Save As.
- **Recent files:** Confirm before re-locating a recent file that no longer exists; alerts no longer block the app.
- **Toasts:** Long messages stay inside the window.
- **Session:** A file opened in the first moments after launch is no longer lost or mixed up with the restored tabs.
- **Privacy:** Tab titles and file paths are now encrypted at rest, along with tab content.
- **Desktop:** Files whose names contain `..` (for example `notes..md`) can be opened, dropped and saved.
- **Desktop:** A file you opened that is later replaced by a link to another file is no longer followed.
- **Desktop:** Only the app's own page can get an app window; a page link or script can no longer open a local file in one.
- **Live Preview:** Ctrl+click on an image inside a link opens the link.
- **Editor:** Typing in very large documents with many links is several times faster.
- **Windows:** A file you may not read or write now says "Permission denied." instead of an internal error, and a file reached through a different drive-letter case or slash style is recognised as the same file.
- **Windows:** Uninstalling removes the downloaded-update cache.
- **Linux:** The .deb package declares all the libraries the app needs.

### Features
- **Desktop:** Drag files onto the window to open them as tabs.
- **Status bar:** Show the real line ending (LF/CRLF) and charset (UTF-8 / UTF-8 BOM) of each tab and keep them on save; the fake zoom indicator is removed.
- **Desktop:** Session log at `<userData>/logs/main.log` (`~/.config/notepad-flux/logs/` on Linux, `%USERPROFILE%\AppData\LocalLow\Notepad Flux\logs\` on Windows) records startup, file open/save/deny events and renderer errors — never file content.
- **Tabs:** Tabs keep a fixed width, shrink as more are opened, and then scroll; the new-tab (`+`) button stays pinned at the far right of the tab bar and never scrolls out of view.

## [1.3.2] — 2026-04-14

### Refactor
- **Updates:** Remove in-app update UI and restore working dialog-based auto-update.

### Chores / Internals
- **Git:** Add `.claude/` to `.gitignore`.

## [1.3.1] - 2026-04-14

### Bug Fixes
- **Updates:** Fixed missing feedback during and after manual update checks in the Settings menu.
- **Updates:** Added `lastCheckTime` to accurately reflect the actual last check time instead of current time.
- **Updates:** Distinguished between manual and automatic update checks, showing "Up to date" immediately after a manual check.
- **Updates:** Added error message display in Settings if update check fails.

## [1.3.0] - 2026-04-14

### Features
- **Updater:** Implement robust update system with manual/auto checks and dev mocking. Added periodic checks every 4 hours and improved UI feedback in Settings and Popups.

### Style
- **UI:** Improve menu bar dragging behavior by adding `-webkit-app-region` properties.

### Chores / Internals
- **Deps:** Add `electron-log` for better update logging and troubleshooting.

## [1.2.10] - 2026-04-14

### Fixed
- **Settings Update Status:** Fixed incorrect "Updates available in desktop app only" message showing in the installed desktop app when up to date. Now correctly shows "Up to date" in desktop app and "Updates available in desktop app only" in browser.

## [1.2.9] - 2026-04-14

### Fixed
- **Update Popup States:** Popup now shows a spinning loader while checking for updates and displays error messages with a warning icon when update checks fail, instead of silently hiding.

## [1.2.8] - 2026-04-14

### Added
- **Tab Bar Drag Handle:** Added invisible drag handle next to the new tab button, allowing better window dragging from the tab bar area.
- **Tab Wheel Scroll:** Mouse wheel now scrolls tabs horizontally when hovering the tab list.
- **Middle Mouse Scroll:** Click and drag with the middle mouse button to scroll through tabs.

### Changed
- **README:** Updated release link to point to the releases page instead of a specific tag.

### Fixed
- **Settings Update Button:** Update button now always visible in Settings About section (grayed out when not in Electron). Status label shows "Up to date" or "Updates available in desktop app only".
- **Settings Draggable Header:** Settings header now supports window dragging across the entire top bar, not just the corner.

## [1.2.7] - 2026-04-14

### Added
- **In-App Auto-Update UI:** Replaced native OS dialogs with a custom bottom-right popup for update notifications. Features download progress bar, version info, and action buttons (Download, Restart to Update, Later).
- **Settings Integration:** Added "Check for Updates" / "Update Now" button in the Settings About section. Always visible, shows current update status and progress.

### Changed
- **Auto-Update Architecture:** Refactored Electron main process to forward all `autoUpdater` events to the renderer via IPC, enabling full in-app control of the update flow.

### Fixed
- **CodeQL Warnings:** Removed redundant always-true conditionals in `useCommands.js` and `crypto.js` flagged by CodeQL code scanning (js/trivial-conditional).

## [1.2.6] - 2026-04-14

### Security
- **Inter-Process Communication:** Implemented `will-navigate` interception in the Electron main process to prevent arbitrary navigation within the application window.
- **Dependencies:** Applied `npm audit fix` to resolve all high-severity vulnerabilities.

### Changed
- **Dependency Updates:** Upgraded Electron to v40.8.5 and other core dependencies (marked, dompurify, codemirror, etc.).

## [1.2.5] - 2026-02-25

### Fixed
- **Release Script:** Improved the changelog extraction script to handle cross-platform line endings (CRLF/LF).

## [1.2.4] - 2026-02-25

### Fixed
- **Release:** Corrected the `electron-builder` configuration for automated release notes.

## [1.2.3] - 2026-02-25

### Security
- **Sanitization:** Consolidated all input sanitization to use `DOMPurify`, replacing various ad-hoc regular expressions and external libraries.
- **Repository Maintenance:** Correctly excluded build artifacts (`dist-electron/`) from the repository to improve security scanning accuracy and reduce bloat.

## [1.2.2] - 2026-02-25

### Fixed
- **Release:** Corrected repository name in `package.json` to enable automated releases via GitHub Actions.

## [1.2.1] - 2026-02-25

### Fixed
- **UI:** Moved the version display to the left side of the status bar for better visibility.
- **Settings:** Simplified the "View Releases" button to use standard link handling, ensuring it opens in the system's default browser.
- **Versioning:** Established `package.json` as the single source of truth for the application version, eliminating hardcoded fallbacks.

## [1.2.0] - 2026-02-24

### Added
- **Auto-Update Pipeline**: The app now checks for updates automatically on startup using `electron-updater`. Users are prompted with a native OS dialog to download and install new versions. Updates are downloaded in the background and applied on the next restart.
- **Version Display**: App version (`v1.2.0`) is now shown in the title bar next to the app icon. Full version info and a link to the GitHub Releases page are available in Settings → About.

### Changed
- **Electron 40**: Upgraded Electron from v39 to v40.0.0.
- **Dependency Updates**: Updated jsdom (27.4.0), eslint (10.x), and various transitive dependencies.

### Security
- Applied npm security audit fixes.
- Resolved several dependency vulnerabilities flagged in audits (#9, #12, #13, #14).

## [1.1.3] - 2025-12-23


### Added
- **Session Persistence:** Implemented immediate tab and metadata saving upon new tab creation to prevent data loss.
- **Session Protection:** Added a robust `beforeunload` listener to ensure all open documents and application states are persisted right before closure.

### Fixed
- **State Reliability:** Resolved issues where the tab order or active tab might reset if the browser/electron process was killed unexpectedly.

## [1.1.2] - 2025-12-21

### Fixed
- **UI/UX:** Fixed an issue where link URL colors were too washed out in dark mode, improving readability.

### Documentation
- **Consistency:** Updated documentation to use a consistent first-person singular voice throughout the README and Desktop Electron guide.

### Refactoring
- **Code Quality:** Streamlined the codebase by removing redundant comments and simplifying logic for better maintainability.

## [1.1.1] - 2025-12-21

### Security & Data Protection
- **Secure Key Storage:** Integrated Electron's `safeStorage` API to protect encryption keys using OS-level credentials.
- **End-to-End Tab Encryption:** Implemented robust encryption for tab content and metadata to ensure user privacy.
- **Content Sanitization:** Integrated `DOMPurify` for advanced HTML sanitization, mitigating XSS risks across the application.
- **IPC Validation:** Hardened Inter-Process Communication with strict path validation and enhanced sandboxing.

### UI/UX & Reliability
- **Input Validation:** Added comprehensive validation and error handling for numeric fields and navigation dialogs.
- **Architecture Refinement:** Streamlined preload and main process logic for improved maintainability and performance.

## [1.1.0] - 2025-12-21

### Security Hardening
- **Process Sandboxing:** Enabled Electron's sandbox mode for all windows.
- **Filename Sanitization:** Automated sanitization to prevent OS-specific character conflicts.
- **IPC Hardening:** Refactored handlers for explicit naming and safer data handling.

### Architecture & Platform
- **Intelligent Storage Paths:** Optimized file handling using platform-specific persistent data paths.
- **Windows Readiness:** Added support for app signing and installer location customization.

### UI/UX Refinements
- **Custom Window Design:** Ensured seamless inheritance of Mica background and specialized title bar styling for spawned windows.

## [1.0.0] - 2025-12-21
- **Initial Release:** Core features including Live Preview Markdown, minimal UI, Dark/Light modes, and cross-platform desktop installers.
