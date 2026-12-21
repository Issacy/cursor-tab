<h1 align="center"><img src="vscode/assets/icon.png" width="40" height="40" align="top" alt=""> Cursor Tab</h1>

[简体中文](README.zh-CN.md) · [Download VSIX](https://github.com/Issacy/cursor-tab/releases/latest) · [All releases](https://github.com/Issacy/cursor-tab/releases)

An unofficial Cursor Tab extension for VS Code with fill-in-the-middle (FIM) completions, next edit suggestions (NES), and cross-file navigation.

**Requirements** — VS Code 1.100+ on desktop and a Cursor account with Tab access. No Cursor editor, separate Java or Node.js runtime, or proxy service is required.

![VS Code showing a diff for a multiline Bash edit](docs/inline-edit.png)

*Native NES diff preview with simulated data. Requires the [VS Code Proposed API](#vs-code-proposed-api).*

## Installation and updates

**Choose one** installation method. For remote workspaces, install the extension and sign in on the local machine only.

<details>
<summary>Install and update the VSIX manually</summary>

Download the `.vsix` from [GitHub Releases](https://github.com/Issacy/cursor-tab/releases/latest). In the Extensions view, select **… → Install from VSIX…**. Repeat with a newer VSIX to upgrade.

</details>

<details>
<summary>Install and update with VSIX Manager</summary>

Install [VSIX Manager](https://marketplace.visualstudio.com/items?itemName=zokugun.vsix-manager) and merge the following configuration into your user `settings.json`. Append to any existing `vsix.extensions` list. Synchronization may uninstall managed extensions omitted from the list.

```json
{
  "vsix.extensions": ["github:Issacy/cursor-tab"],
  "vsix.restart.mode": "reload-windows"
}
```

Run the appropriate command from the Command Palette (<kbd>F1</kbd>). This configuration does not schedule automatic updates.

| Operation | Command |
| --- | --- |
| Install the latest release from the [built-in GitHub source](https://github.com/zokugun/vscode-vsix-manager#github) | **VSIX Manager: Synchronize extensions** |
| Update installed, managed extensions only | **VSIX Manager: Update only installed extensions** |

**Window reloads and command localization**

In VS Code 1.151.0, restarting only the extension host after an upgrade can leave command titles in English. The optional `vsix.restart.mode` setting applies to all managed extensions. With `reload-windows`, VSIX Manager reloads the window only when a restart is required. If command titles still differ from the display language, run **Developer: Reload Window**.

**Adopting a manual installation**

VSIX Manager 0.13.0 identifies local installations by extension ID and checks for updates by repository name. If Cursor Tab remains `unmanaged` after synchronization, use the following procedure.

1. Temporarily set the Cursor Tab entry in `vsix.extensions` to `"Issacy.cursor-tab"` and save.
2. Run **VSIX Manager: Adopt unmanaged extensions**. Verify that the list includes `Issacy.cursor-tab` before confirming.
3. Restore `"github:Issacy/cursor-tab"`, save, and run **VSIX Manager: Update only installed extensions**.

**GitHub API rate limits (`403 rate limit exceeded`)**

[GitHub's REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) allows 60 unauthenticated requests per hour per public IP. Clients sharing a proxy or VPN exit share that limit. After reaching the limit, wait for the reset, install the VSIX manually, or authenticate with a personal access token (typically 5,000 requests per hour per account).

1. Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new) with read-only access to public repositories. Store it in the user environment variable `VSIX_GITHUB_TOKEN` on each machine. Keep the token out of `settings.json`.
2. Fully restart VS Code to load the environment variable. VSIX Manager 0.13.0 does not reuse VS Code's GitHub session. Requests remain unauthenticated if the variable is missing.
3. Merge the following source configuration, replace the original entry with `gh:Issacy/cursor-tab`, and retry the installation or update.

```json
{
  "vsix.sources": {
    "gh": {
      "type": "github",
      "token": "env:VSIX_GITHUB_TOKEN"
    }
  },
  "vsix.extensions": ["gh:Issacy/cursor-tab"]
}
```

</details>

## Quick start

> **Data sent to Cursor** — Editor suggestions are off by default. Once enabled, they apply to all trusted windows, including remote and virtual workspaces. Requests include document text and unsaved changes, and may include deleted text and snippets from other files. Disable suggestions before editing sensitive content. See [Data and access](#data-and-access).

1. Open a code file in a trusted window with VS Code inline suggestions enabled. Basic suggestions require no Proposed API access.
2. Open the Command Palette (<kbd>F1</kbd>), run **Cursor Tab: Sign In via Browser**, and authorize the extension.
3. If the status bar shows **Off**, select it and confirm to enable editor suggestions.
4. Edit the document or run **Cursor Tab: Request Suggestion** to trigger a prediction. Press <kbd>Tab</kbd> to accept an inline completion.

## Editor suggestions and navigation

Cursor Tab uses a single `StreamCpp` request for FIM and NES. An insertion at the caret appears as an inline completion. Other edits appear as diffs. A navigation hint moves the caret without changing the code.

| Feature | Shortcut | Behavior |
| --- | --- | --- |
| Inline completion (FIM) | <kbd>Tab</kbd> | Inserts the suggestion. Partial acceptance by word or line and typing a matching prefix both preserve the remaining text. |
| Next edit suggestion (NES) | <kbd>Tab</kbd> | Jumps to the edit for review. Press again to apply. At the target, one press applies the edit. |
| Cursor prediction | <kbd>Tab</kbd> | Jumps to the first non-whitespace character on the indicated line. Targets can be on adjacent lines or in other files. |
| Cancellation | <kbd>Esc</kbd> | Dismisses the preview and cancels pending requests. Applied edits can be undone individually. |

Suggestion lists and snippet navigation take priority. <kbd>Tab</kbd> accepts next edits and jumps even at the start of a line or within indentation. Press <kbd>Esc</kbd> to dismiss the suggestion and restore the default behavior of <kbd>Tab</kbd>.

Without native previews, hover over an edit to compare changes. Navigating to a long or multiline edit opens the preview automatically.

<details>
<summary>Streaming, cross-file navigation, and suggestion caching</summary>

- **Streaming** — One response can contain several edits and jumps. Cursor Tab can display the first edit while the response is still streaming. Moving the caret away or typing conflicting text cancels the remaining suggestions. Moving the caret alone does not trigger a request.
- **Navigation** — Cursor Tab offers the first jump in each sequence of consecutive targets. After a jump, it skips further jumps until the next edit, including in the follow-up response. Accepted edits that add or remove lines shift later targets in the same file.
- **Follow-up predictions** — A jump within the same file reuses queued edits when available. Otherwise, Cursor Tab requests a prediction at the destination. Accepting the last edit also triggers a prediction if no jump is pending.
- **Cross-file navigation** — Accepting `Tab → lib/callee.ts:42` opens the file at line 42 or switches to the editor group already showing it. If the file is visible and Cursor requests a follow-up, prediction can start when you accept the preceding edit. If opening the file takes more than three seconds, the extension displays a warning and continues waiting.
- **Diagnostics** — If a follow-up returns no edits, a new error on or adjacent to the caret line within two seconds of acceptance can trigger one retry.
- **Suggestion cache** — The extension tracks up to five pending predictions across up to six same-line insertions each. If the input matches a prediction before the next request, only the remaining text is shown. <kbd>Esc</kbd>, switching editors, or incompatible edits clear the cache.

</details>

## VS Code Proposed API

Availability depends on the VS Code version and the permissions granted to Cursor Tab.

| Proposed API | Feature |
| --- | --- |
| `inlineCompletionsAdditions` | Native diff previews and optional suppression of GitHub Copilot inline completions and NES in documents where Cursor Tab is active. Copilot settings remain unchanged. |
| `terminalCompletionProvider` | Suggestions in the integrated terminal’s native completion list. Enable terminal suggestions separately. |

1. Select **Enable** on first launch or run **Cursor Tab: Enable Proposed API**.
2. Confirm the change. Cursor Tab backs up `product.json` in extension storage and updates only its own entry in the VS Code installation. Windows may request User Account Control (UAC) approval to elevate PowerShell for this write.
3. Select **Quit VS Code** and relaunch, or select **Later** to apply the change on the next full restart.

VS Code updates may reset permissions. For a read-only installation, quit VS Code completely and try `code --enable-proposed-api=issacy.cursor-tab`.

## Terminal suggestions

Terminal suggestions have a separate on/off setting that persists across restarts. VS Code controls when the suggestion list opens. Cursor Tab registers no extra trigger characters.

> **Command privacy** — Cursor receives the entire command line, including passwords and tokens in arguments. Disable terminal suggestions before entering sensitive commands.

1. Grant `terminalCompletionProvider` access. Enable VS Code shell integration and `terminal.integrated.suggest.enabled`.
2. Sign in and run **Cursor Tab: Toggle Terminal Suggestions** in a trusted window.
3. In a new PowerShell or Bash terminal, type `git lo` and press <kbd>Ctrl+Space</kbd>. Select a Cursor Tab suggestion and press <kbd>Tab</kbd> to insert it.

Cursor Tab offers at most one suggestion per request. It uses the first valid insertion at the original caret and keeps only the first line. It skips replacements, edits elsewhere, and insertions whose first line is blank or contains control characters. Existing arguments after the caret are preserved.

Set `terminal.integrated.suggest.runOnEnter` to `never` to review commands before execution.

## Settings

Run **Cursor Tab: Options** for common settings or search for `cursorTab` in VS Code user settings. Commands and menus support English and Simplified Chinese.

| Setting | Default | Description |
| --- | --- | --- |
| `cursorTab.editor.enabled` | `false` | Enables FIM and NES globally for workspace files, standalone files, and untitled documents. |
| `cursorTab.terminal.enabled` | `false` | Enables integrated terminal suggestions. |
| `cursorTab.excludeCopilot` | `true` | Suppresses Copilot suggestions when `inlineCompletionsAdditions` is available. |
| `cursorTab.remindProposedApi` | `true` | Prompts for missing Proposed API permissions at startup. **Don't Ask Again** disables the prompt. |
| `cursorTab.editor.debounceMs` | `250` | Shared debounce interval for automatic editor suggestions and terminal requests in milliseconds. Set to `0` for immediate requests. Manual editor requests and follow-up predictions bypass this delay. |

Both providers use a 10-second request timeout starting after debounce. Undo and redo trigger predictions like ordinary edits. Multiple cursors, active selections, and multi-change events suppress automatic predictions.

### Language settings and file exclusions

`cursorTab.editor.enabledLanguages` controls automatic suggestions independently of Copilot. Specific VS Code language IDs override `*`. Plain text, Markdown, and source control input boxes default to manual requests only. Manual requests bypass the language setting, but follow-up predictions still respect it.

`cursorTab.editor.excludeGlobs` matches file paths for both automatic and manual requests. A custom list replaces all defaults. Set it to `[]` to disable exclusions. The defaults may miss sensitive files such as SSH private keys.

**Default configuration**

```json
{
  "cursorTab.editor.enabledLanguages": {
    "*": true,
    "plaintext": false,
    "markdown": false,
    "scminput": false
  },
  "cursorTab.editor.excludeGlobs": [
    "**/.env*",
    "**/*.pem",
    "**/*.key",
    "**/*.cert",
    "**/*.crt",
    "**/.dev.vars",
    "**/secrets.yml"
  ]
}
```

### File length and context window

Lengths count UTF-16 code units, including line breaks. Cursor Tab sends the full document below the threshold, trims it at or above the threshold, and skips files over the limit.

| Setting | Default | Range and behavior |
| --- | ---: | --- |
| `cursorTab.editor.maxFileChars` | 5,000,000 | File limit, from the trimming threshold to 5,000,000. Legacy value `0` selects the maximum. |
| `cursorTab.editor.largeFileThresholdChars` | 50,000 | Trimming threshold, from 1 to 50,000. |
| `cursorTab.editor.largeFileContextRadius` | 300 | Context radius, from 0 to 300 lines. Setting `0` keeps text only on the caret line. |

A positive radius retains up to twice that many lines (600 by default), shifting the window at file boundaries. Other lines retain only line breaks. Edits use the full local document. The radius does not limit history, diagnostics, or other file snippets.

## Data and access

### Request contents

Remote workspaces also use local credentials and network connections.

| Source | Data sent to Cursor |
| --- | --- |
| Current document | Text including unsaved edits, path, language, and caret position. Paths outside the workspace may be absolute. |
| Edit history | Up to 90 recent edits across files, including deleted text. |
| Diagnostics | Up to 10 errors in the current file and up to 10 unresolved errors recorded in the last 20 seconds. |
| Other documents | Depending on Cursor's configuration, paths, line ranges, and visible code from other editor groups and files viewed in the last 15 minutes. |
| Integrated terminal | Command line, caret position, synthetic filename, and shell language. Excludes terminal output, command history, working directory, and editor context. |

Background collection respects language, file length, and exclusion settings. The in-memory cache may retain the last visible snippets of closed files. Signing out or disabling editor suggestions clears the window’s cache.

### Authentication and credentials

Browser authorization times out after three minutes. Cursor Tab uses VS Code’s `SecretStorage` and does not read the local Cursor profile or refresh tokens automatically. **Cursor Tab: Sign Out Locally** removes the token and disables editor suggestions without ending the browser session.

## Troubleshooting

Run **Cursor Tab: Toggle Debug Logging** to record events in **Output → Cursor Tab** for the current window. Toggle again or reload to stop. **Cursor Tab: Show Debug Log** only opens the panel. Logs omit source code, paths, commands, suggestion text, credentials, and raw errors.

| Symptom | Diagnosis |
| --- | --- |
| Requests rejected after sign-in | Check Tab access and token expiry. The server may reject requests using the unofficial protocol even after successful sign-in. |
| No editor suggestions | Verify workspace trust, **On** in the status bar, one caret, and no selection. Run **Cursor Tab: Request Suggestion** and inspect `result`. |
| Only manual requests work | `result=language` indicates a disabled language. Check `cursorTab.editor.enabledLanguages`. |
| All requests skipped | `result=protected-file` indicates a file exclusion. `result=size` indicates a file above the limit. |
| Terminal suggestions require manual triggering | Check `providerRegistered`, `suggest`, and `quickSuggestions` in `env`. For suggestions after the command name, check `arguments` under `terminal.integrated.suggest.quickSuggestions`. |

<details>
<summary>Debug log fields and events</summary>

`env` records versions, sign-in status, workspace trust, and suggestion settings. Use the request number to correlate events and `event=preview` to trace preview state.

Timings are in milliseconds. A dash (`-`) indicates an unavailable measurement. Editor timing starts after the debounce interval. Terminal timing starts when VS Code invokes the completion provider.

| Field or event | Meaning |
| --- | --- |
| `stage`, `http` | Request stage and HTTP status. Network failures may include codes such as `ECONNRESET`. |
| `connection`, `connectMs` | HTTP/2 connection reuse and setup time. Connections shared by the same account within a window close after 30 seconds of inactivity. |
| `headersMs`, `firstDataMs`, `firstEditMs` | Time to response headers, first data chunk, and first complete candidate with text. |
| `firstPresentMs`, `firstShownMs`, `ms` | Time to first preview submission, first display callback, and end of processing. The callback may arrive after the result is logged. |
| `debounceMs`, `inputToShownMs` | Debounce interval and total time from input to display callback. |
| `chars`, `sentChars` | Original and transmitted UTF-16 lengths. Lines and columns are one-based. Edit offsets are zero-based and account for preceding edits. |
| `no-frames`, `no-text`, `empty-text`, `unchanged` | End frame only, missing text field, empty text, or unchanged content, respectively. |
| `cursor-only`, `jump-ready`, `jump-accepted`, `jump-skipped` | Position-only prediction, navigation hint available, jump accepted, or jump skipped. |
| `inline-provided`, `inline-shown` | Submission to VS Code and confirmation of display. `visibility=unavailable` indicates that no display callback is available. |
| `edit=2/3`, `edit-matched`, `accepted` | `2/3` indicates the second of three edits. The total is `?` while streaming. Typing can trigger `edit-matched`. Only `accepted` confirms acceptance. |
| `cache-hit`, `continuation start parent=12` | Cached suggestion reused or follow-up prediction triggered by request 12. |
| `fallback=caret` | A subsequent range overlapped, was invalid, or lacked text. Only validated consecutive insertions at the caret remain. |
| `terminal-suggestion`, `terminal-filtered` | Suggestion submitted to VS Code or filtered for the specified `reason`. The extension cannot confirm whether the terminal displayed the list. |

</details>

## Development

### Local build

Use JDK 17, Node.js 22.12+, and npm. Run from the repository root. On Windows, replace `./gradlew` with `.\gradlew.bat`.

```sh
./gradlew :core:allTests :core:jsNodeProductionLibraryDistribution
cd vscode
npm ci
npm test
npm run package
```

The VSIX is written to `vscode/`. Rebuild the Kotlin/JS library after Kotlin changes. Run `npm run icons` in `vscode/` to regenerate icons.

### Core architecture

The Kotlin Multiplatform (KMP) core tracks document versions, computes edit history, trims context, and resolves edit positions. The VS Code extension runs the Kotlin/JS library in a Node.js worker thread. The JVM implementation uses coroutines.

The extension host sends an initial document snapshot to the worker, followed by incremental changes. A version gap triggers a fresh snapshot. This synchronization is local. Requests to Cursor still follow the [context window settings](#file-length-and-context-window).

## Roadmap

- [ ] Integrate Cursor File Sync to send incremental changes by document version after initial synchronization.
- [ ] Build a JetBrains plugin on the JVM implementation of the KMP core.

## Acknowledgements

Thanks to the [Cursor](https://cursor.com/) team for creating Cursor Tab and inspiring this extension's follow-up predictions and cross-file navigation.

- [neocursor.nvim](https://github.com/teocns/neocursor.nvim) for protocol examples
- [Unify Chat Provider (UCP)](https://github.com/smallmain/vscode-unify-chat-provider) for VS Code interaction patterns
- [pi-cursor-oauth](https://github.com/kenryu42/pi-cursor-oauth) for the browser authorization flow

## License and disclaimer

Cursor Tab is an independent project unaffiliated with Cursor.

The project's own code and documentation are available under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). Releases through [v0.2.30](https://github.com/Issacy/cursor-tab/blob/v0.2.30/LICENSE) remain under MIT. [Third-party components](THIRD_PARTY_NOTICES.txt) retain their original licenses.
