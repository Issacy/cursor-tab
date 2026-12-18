# Cursor Tab

Unofficial Cursor Tab integration for multiple IDEs.

[简体中文](README.zh-CN.md)

**Experimental.** This first build targets desktop VS Code. It uses a browser to sign in and runs inside the extension host. You don't need Cursor, a proxy service, Java or a separate Node.js installation to use the VSIX. The protocol is unofficial. Live login and Tab access have not been verified. A successful login does not guarantee that Cursor will accept prediction requests.

## Try it

1. Use **Extensions: Install from VSIX...** and select `vscode/cursor-tab-0.2.15.vsix` from a local build.
2. Open a code file in a trusted local folder. Run **Cursor Tab: Sign In via Browser** and approve the login. You can cancel it in VS Code.
3. Click the status bar arrow labeled **Off** or run **Cursor Tab: Toggle Global Editor Suggestions**. Review the data notice. One confirmation enables suggestions across all trusted local projects, including future projects. The choice persists after restarts and updates. Turn it off with the same command.
4. Type and pause for 350 ms or run **Cursor Tab: Request Suggestion**. For easier testing, turn on VS Code inline suggestions and pause other completion providers.

| Suggestion | Action |
| --- | --- |
| Fill in the middle (FIM) | Tab accepts the ghost text. Typing a matching prefix or accepting a word or line keeps the remaining text and subsequent suggestions. |
| Next edit suggestion (NES) | Tab jumps to the marker, then Tab applies the edit. You can also move directly to the target. |
| Indentation | Tab indents in leading whitespace. Use Ctrl+Alt+] (Cmd+Alt+] on macOS) to jump to or accept an NES there. An explicit jump arms Tab at the target. |
| Review | With `inlineCompletionsAdditions` and inline suggestions enabled, VS Code previews changes directly in the editor. Otherwise, hover over the edit or jump to a long or multiline edit to compare the original and proposed code. Highlighting depends on the file language and theme. Each accepted edit can be undone separately. |
| Dismiss | Escape cancels pending work, including the typing delay. Native suggestion lists and snippet navigation take priority. You can also run **Cursor Tab: Dismiss Suggestion**. |

A complete edit with an explicit range can appear while later edits are still arriving. Accepting it keeps the request open. Other changes or moving away discard pending suggestions. Deletions and text without a range wait for the full response. Accepted edits stay in the document if the stream fails. Predictions cover the active file. Once you accept the last edit and the stream ends, Cursor Tab immediately sends the updated file for one more prediction (logged as `continuation`). It never prefetches. If the response has no suggestions, it stops.

## Options

Press Ctrl+Shift+P and run **Cursor Tab: Options**. Choose an item to toggle editor suggestions, terminal suggestions, Copilot exclusion, proposed API reminders or debug logging. The menu stays open and refreshes after each change. Press Escape to close it. The menu follows the VS Code display language (English or Simplified Chinese). The editor switch (`cursorTab.editor.enabled`) defaults to off. Signing out also turns it off. Remote workspaces and files outside local projects are excluded.

## Debug logging

Run **Cursor Tab: Toggle Debug Logging** or select **Debug logging** in **Cursor Tab: Options**. The same action turns it off. Enabling opens **Output → Cursor Tab** immediately. **Cursor Tab: Show Debug Log** only opens the output. Logging applies only to this window and turns off on reload or restart. The previous setting `cursorTab.verbose` is ignored. Turning logging off leaves existing output intact.

Each request has a local number, trigger, elapsed milliseconds, HTTP status when available, frame counts, candidates and edits. `no-frames` means only the stream ending arrived. `cursor-only` indicates a cursor target without an edit. `no-text` indicates other frames without text. `empty-text` and `unchanged` indicate no applicable change. For failures check `stage`. An `inline` result means an inline suggestion was requested from VS Code. Display still depends on the editor.

The editor and terminal share an HTTP/2 connection for the same account in one window. It closes after 30 seconds idle. `connection=new` or `connection=reused` identifies the session used for a request. `headersMs`, `firstEditMs`, `firstPresentMs` and `ms` measure elapsed time from request start to the response headers, first complete candidate with a text field, first preview request and completion of processing. These times exclude the editor debounce. `firstShownMs` comes from the optional inline display callback and may arrive after the result line. A dash means no measurement was available.

Match entries by request number. The caret and inclusive line spans are one-based. Parentheses show text lengths. Edit offsets are zero-based UTF-16 positions in each successive document. For example, `candidate=2 issue=overlap` indicates a conflicting second range. If a later range overlaps, extends past the document or lacks text, `fallback=caret` indicates that only verified consecutive insertions starting at the caret are offered. The rest are discarded. `inline-provided` records a handoff to VS Code. With the inline completions proposal enabled, `inline-shown` records VS Code reporting that it showed the suggestion.

Logs omit source, paths, commands, suggestion contents, tokens and raw errors. Turning logging off stops new entries without erasing prior output.

## Optional VS Code APIs

On first launch, choose **Enable** or run **Cursor Tab: Enable Proposed API** later. With your consent the extension backs up the local VS Code installation's `product.json` in extension storage and adds its own entry for `inlineCompletionsAdditions` and `terminalCompletionProvider`. In the second dialog, choose **Quit VS Code** to close all windows, then launch VS Code again. Choose **Later** to keep working until your next full restart. An update may reset the grants. **Don't Ask Again** turns off `cursorTab.remindProposedApi`. On a read-only installation try launching with `code --enable-proposed-api=issacy.cursor-tab` after quitting. API availability varies by VS Code build.

- **Copilot**. With the inline API available, `cursorTab.excludeCopilot` defaults to true. Cursor Tab asks VS Code to exclude Copilot inline and next edit suggestions in the active project folder while editor suggestions are enabled. Turning off editor suggestions releases the exclusion. Your Copilot settings stay unchanged.
- **Terminal**. Off by default. After signing in, run **Cursor Tab: Toggle Terminal Suggestions** in a trusted local window. This changes the user setting `cursorTab.terminal.enabled` across restarts, independently of the editor switch. Enable VS Code shell integration and `terminal.integrated.suggest.enabled`. In a new integrated PowerShell or Bash terminal, type `git lo` and press Ctrl+Space. Look for **Cursor Tab** in the native suggestion list and press Tab to insert. Review the command before running it. Keep `terminal.integrated.suggest.runOnEnter` set to `never` to avoid executing on acceptance with Enter.

Terminal requests send the current line **including arguments**, caret position and a synthetic shell filename/language. No terminal output, history or working directory is added. Only single-line insertions at the caret are offered. Lines starting with whitespace, lines over 512 UTF-16 units and common credential patterns are skipped. Filters can miss secrets. Turn off terminal suggestions before typing sensitive commands. Shell integration, network latency and model output affect availability.

## Data and access

While editor suggestions are enabled, each editor prediction sends the active file's **full text including unsaved changes**, relative path, language and caret position to Cursor. No other files or edit history are attached. Files over 100,000 UTF-16 code units, plaintext, logs and several sensitive paths such as `.env`, `.ssh` and `*.key` are skipped. This filter cannot detect all secrets. Disable suggestions before opening sensitive code.

Browser approval is polled for up to three minutes. The extension keeps the access token in VS Code SecretStorage and never reads a Cursor profile. **Cursor Tab: Sign Out Locally** removes the local token. It does not revoke a browser session. There is no automatic token refresh. If access is denied, suggestions pause. Check your account's Tab access and sign in again if needed.

## Build

Use JDK 17, Node.js 22.12+ and npm. On Windows use `.\gradlew.bat` in the first command.

```sh
./gradlew :core:allTests :core:jsNodeProductionLibraryDistribution
cd vscode
npm ci
npm test
npm run package
```

Run `npm run icons` in `vscode/` to regenerate the extension PNG and the monochrome status bar font from the artwork in `assets/`.

The Kotlin Multiplatform core maps line replacements to ordered UTF-16 edits and runs tests on JVM and JS. The VS Code adapter bundles the JS build with TypeScript. Rebuild the JS distribution after changing Kotlin. A JetBrains adapter is planned.

## Acknowledgements

Thanks to these projects for the protocol examples, editor interaction ideas and browser login flow, respectively.

- [neocursor.nvim](https://github.com/teocns/neocursor.nvim)
- [Unify Chat Provider (UCP)](https://github.com/smallmain/vscode-unify-chat-provider)
- [pi-cursor-oauth](https://github.com/kenryu42/pi-cursor-oauth)

Independent community project. No affiliation with Cursor. [MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.txt)
