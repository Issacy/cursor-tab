# Cursor Tab

Unofficial Cursor Tab integration for multiple IDEs.

[简体中文](README.zh-CN.md)

**Experimental.** This first build targets desktop VS Code. It uses a browser to sign in and runs inside the extension host. You don't need Cursor, a proxy service, Java or a separate Node.js installation to use the VSIX. The protocol is unofficial. Live login and Tab access have not been verified. A successful login does not guarantee that Cursor will accept prediction requests.

## Try it

1. Use **Extensions: Install from VSIX...** and select `vscode/cursor-tab-0.2.8.vsix` from a local build.
2. Open a code file in a trusted local folder. Run **Cursor Tab: Sign In via Browser** and approve the login. You can cancel it in VS Code.
3. Click the arrow icon labeled **Off** on the right of the status bar or run **Cursor Tab: Toggle Suggestions for This Session**. Review the data notice before enabling it. Only one folder is enabled in the current window. Restarting the extension resets that choice.
4. Type and pause for 350 ms or run **Cursor Tab: Request Suggestion**. For easier testing, turn on VS Code inline suggestions and pause other completion providers.

| Suggestion | Action |
| --- | --- |
| Fill in the middle (FIM) | Press Tab to accept the inline insertion at the caret. |
| Next edit suggestion (NES) | Check the target line in the status bar. Press Tab to jump if needed, hover over the highlighted range to inspect the edit, then press Tab at the target to apply it. |
| More edits in the same response | Accept each in sequence. An unrelated edit discards the rest. Cross-file jumps are not supported. |
| Dismiss | Press Escape or run **Cursor Tab: Dismiss Suggestion**. |

## Options

Press Ctrl+Shift+P and run **Cursor Tab: Options**. Choose an item to toggle editor suggestions, terminal suggestions, Copilot exclusion or proposed API reminders. The menu follows the VS Code display language (English or Simplified Chinese). Only the editor switch is scoped to the current session.

## Optional VS Code APIs

On first launch, choose **Enable** or run **Cursor Tab: Enable Proposed API** later. With your consent the extension backs up the local VS Code installation's `product.json` in extension storage and adds its own entry for `inlineCompletionsAdditions` and `terminalCompletionProvider`. In the second dialog, choose **Quit VS Code** to close all windows, then launch VS Code again. Choose **Later** to keep working until your next full restart. An update may reset the grants. **Don't Ask Again** turns off `cursorTab.remindProposedApi`. On a read-only installation try launching with `code --enable-proposed-api=issacy.cursor-tab` after quitting. API availability varies by VS Code build.

- **Copilot**. With the inline API available, `cursorTab.excludeCopilot` defaults to true. Cursor Tab asks VS Code to exclude Copilot inline and next edit suggestions in the folder enabled in this session. Turning off editor suggestions releases the exclusion. Your Copilot settings stay unchanged.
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
