# Cursor Tab

[简体中文](README.zh-CN.md) · [Download the VSIX](https://github.com/Issacy/cursor-tab/releases/latest) · [Releases](https://github.com/Issacy/cursor-tab/releases)

An unofficial Cursor Tab extension for **desktop VS Code**. Accept inline completions with Tab, jump to the next edit in the current file or another file, and review changes before applying them. Sign in through your browser with a Cursor account that has Tab access. You don't need the Cursor editor, a proxy, Java or Node.js to use the VSIX.

![VS Code showing a suggested multiline Bash edit beside the original line](docs/inline-edit.png)

*Native edit preview in VS Code with a simulated suggestion. The preview uses VS Code's optional proposed API.*

## Installation and updates

Use desktop VS Code 1.100 or later. For remote workspaces, install Cursor Tab and sign in on your local machine. Requests use your local credentials and network, even for remote files and terminals.

### Install manually

Download the `.vsix` asset from the [latest release](https://github.com/Issacy/cursor-tab/releases/latest). In the Extensions view, choose **… → Install from VSIX…** and select the file. Repeat to upgrade.

### Install with VSIX Manager

Install [VSIX Manager](https://marketplace.visualstudio.com/items?itemName=zokugun.vsix-manager). Merge the following into your user `settings.json`. If you already use `vsix.extensions`, append the entry and keep the others. Synchronizing can uninstall managed extensions omitted from the list.

```json
{
  "vsix.extensions": ["github:Issacy/cursor-tab"],
  "vsix.restart.mode": "reload-windows"
}
```

- **First install** — Press F1 and run **VSIX Manager: Synchronize extensions**. The [built-in GitHub source](https://github.com/zokugun/vscode-vsix-manager#github) finds the latest release.
- **Later updates** — Run **VSIX Manager: Update only installed extensions**. These settings alone do not schedule updates.

**Why reload the window?** On VS Code 1.151.0, restarting just the extension host after a VSIX upgrade can leave command titles in English. The optional `vsix.restart.mode` setting above tells VSIX Manager to reload the window when it detects a restart is needed. It applies to all managed extensions.

The confirmation prompt only warns that a reload may occur. If command titles still appear in the wrong language, run **Developer: Reload Window** manually.

<details>
<summary>Already installed Cursor Tab manually?</summary>

VSIX Manager 0.13.0 matches installed extensions by ID during adoption. The GitHub entry identifies a repository, so synchronizing alone can leave Cursor Tab marked as `unmanaged`.

1. Temporarily use `"Issacy.cursor-tab"` as the Cursor Tab entry in `vsix.extensions`. Save the file.
2. Run **VSIX Manager: Adopt unmanaged extensions**. Review the list and confirm that it includes `Issacy.cursor-tab` before accepting.
3. Replace that entry with `"github:Issacy/cursor-tab"` and save. Run **VSIX Manager: Update only installed extensions** to check GitHub Releases.

</details>

<details>
<summary>GitHub returns 403 (rate limit exceeded)</summary>

[GitHub's REST API limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) allow 60 unauthenticated requests per hour per public IP. A shared proxy or VPN can exhaust that quota. You can wait for the reset, install manually, or use a token for the usual authenticated limit of 5,000 requests per hour per account.

1. Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new) with read-only access to public repositories. Set it as the user environment variable `VSIX_GITHUB_TOKEN` on each machine. Keep the token out of `settings.json`.
2. Fully quit VS Code and reopen it to pick up the variable. VSIX Manager 0.13.0 does not automatically use your VS Code GitHub sign-in. If the variable is missing, requests remain anonymous.
3. Add the source below to `vsix.sources` and replace `github:Issacy/cursor-tab` with `gh:Issacy/cursor-tab` in `vsix.extensions`. Retry the install or update command.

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

## Get started

**What gets sent to Cursor?** Editor requests include **text from the active file, including unsaved changes**, along with the file path, language and cursor position. Smaller files are sent in full. Requests can also include recent edits (including deleted text), diagnostics and visible snippets from other files. See [Data and access](#data-and-access) for the large-file policy. Editor suggestions are off by default. Enabling them covers all trusted windows, including remote and virtual workspaces. Turn them off before editing sensitive code.

1. Open a file or create a new document in a trusted window. You can skip the proposed API prompt and still use editor suggestions. See [Optional VS Code APIs](#optional-vs-code-apis) before granting access.
2. Press F1, run **Cursor Tab: Sign In via Browser**, and approve the login in your browser.
3. If the status bar shows **Off**, click it and confirm to enable editor suggestions. If it already shows **On**, you can start typing.
4. Make sure VS Code's inline suggestions are enabled. Type a few characters and pause for 250 ms, or run **Cursor Tab: Request Suggestion**.

The extension uses an unofficial protocol. A successful login does not guarantee Tab access. Standalone files and untitled documents work without a workspace folder. VS Code provides a workspace-relative path for project files and may return an absolute path for standalone files.

## Working with suggestions

`cursorTab.editor.enabledLanguages` controls automatic inline and next edit suggestions independently of GitHub Copilot. The defaults are `{ "*": true, "plaintext": false, "markdown": false, "scminput": false }`. A specific VS Code language ID overrides `*`. **Cursor Tab: Request Suggestion** bypasses only the language setting. After you accept the last edit, automatic predictions resume only in enabled languages.

| When you see | What to do |
| --- | --- |
| Inline text at the cursor | Press **Tab** to accept it. Type a matching prefix or accept a word or line to keep the remaining suggestion. |
| A change elsewhere in the file | Press **Tab** to jump to the edit, review it, then **Tab** to apply. If you're already at the edit, one press applies it. |
| A hint such as `Tab → lib/callee.ts:42` | Press the indicated shortcut to focus the file at the first non-whitespace character on that line. Review the new suggestion before accepting it. |
| A pending edit or jump | Follow the displayed shortcut. For ordinary edits with only whitespace before the caret, **Tab** still indents. Press **Ctrl+Alt+]** (**Cmd+Alt+]** on macOS) instead. Cursor jumps have their own shortcut hint. |
| An unwanted suggestion | Press **Esc** to dismiss it or cancel a pending request. Undo each accepted edit separately. Suggestion lists and snippet navigation take priority. |

A response can contain several edits. You can accept the first complete edit while others are still arriving. A jump within or across files can appear on its own or after the last edit. The extension checks the target in the background, reuses visible splits and only changes focus on acceptance. If Cursor explicitly requests a follow-up after an accepted edit, a visible target can start its prediction before you jump. Otherwise the target request starts on arrival. Without a jump, the last accepted edit triggers a prediction in the updated file. If the continuation has no suggestion, a new error on the caret line or an adjacent line within two seconds can trigger one retry. Moving away or typing something different discards pending edits.

Moving the caret alone does not request a suggestion. A nonmodal warning appears if loading the target or switching editors takes more than three seconds. The jump continues to wait.

Run **Cursor Tab: Options** to toggle editor suggestions, terminal suggestions, Copilot exclusion, API reminders or debug logging. Commands and menus support English and Simplified Chinese.

## Optional VS Code APIs

On first launch, choose **Enable** or run **Cursor Tab: Enable Proposed API** later. With your consent the extension backs up the local VS Code installation's `product.json` in extension storage and adds its own entry for `inlineCompletionsAdditions` and `terminalCompletionProvider`. If Windows denies write access, a UAC prompt asks for permission to run Windows PowerShell just for this update. VS Code keeps its current permissions. You can cancel and retry later. After a successful update, choose **Quit VS Code** to close all windows, then launch VS Code again. Choose **Later** to keep working until your next full restart. An update may reset the grants. **Don't Ask Again** turns off `cursorTab.remindProposedApi`. On a read-only installation try launching with `code --enable-proposed-api=issacy.cursor-tab` after quitting. API availability varies by VS Code build.

- **Native edit previews**. With `inlineCompletionsAdditions` and inline suggestions enabled, VS Code shows edits directly in the editor. Otherwise, hover over the edit to compare the original and proposed code. A popup opens when you jump to a long or multiline edit. Highlighting depends on the file language and theme.
- **Copilot**. With the inline API available, `cursorTab.excludeCopilot` defaults to true. Cursor Tab asks VS Code to exclude Copilot inline and next edit suggestions while Cursor Tab is enabled for the active document. Turning off editor suggestions releases the exclusion. Your Copilot settings stay unchanged.
- **Terminal**. Off by default. After signing in, run **Cursor Tab: Toggle Terminal Suggestions** in a trusted window. This changes the user setting `cursorTab.terminal.enabled` across restarts, independently of the editor switch. Enable VS Code shell integration and `terminal.integrated.suggest.enabled`. In a new integrated PowerShell or Bash terminal, type `git lo` and press Ctrl+Space. Look for **Cursor Tab** in the native suggestion list and press Tab to insert. Review the command before running it. Keep `terminal.integrated.suggest.runOnEnter` set to `never` to avoid executing on acceptance with Enter.

Terminal requests send the current line **including arguments**, caret position and a synthetic shell filename/language. No terminal output, history or working directory is added. Only single-line insertions at the caret are offered. **The command line is sent verbatim, including passwords and tokens.** Turn off terminal suggestions before typing sensitive commands. Shell integration, network latency and model output affect availability.

## Data and access

`cursorTab.editor.debounceMs` controls how long the editor waits after the last keystroke before requesting an automatic suggestion. The default is 250 ms. Set it to `0` to request immediately. Manual requests, predictions after acceptance and terminal suggestions keep their own timing.

While you type, Cursor Tab keeps up to five recent in-flight predictions in memory and checks up to six consecutive same-line insertions per prediction. If you have already typed part of a suggestion, only the remaining edit appears. A hit before the typing delay expires saves a request. Otherwise the normal request proceeds. Esc, changing editors and incompatible edits discard the candidates. Look for `event=cache-hit` in the debug log.

| Editor setting | Default | Effective range |
| --- | ---: | --- |
| `cursorTab.editor.maxFileChars` | 5,000,000 | The threshold through 5,000,000. Larger files are skipped. Legacy zero uses 5,000,000. |
| `cursorTab.editor.largeFileThresholdChars` | 50,000 | 1 to 50,000. Trimming starts at this length. |
| `cursorTab.editor.largeFileContextRadius` | 300 | 0 to 300 lines. Zero keeps only the caret line. |

Lengths count UTF-16 code units, including line breaks. Smaller files are sent in full. A positive radius keeps up to twice that many lines, shifting the window at either end. Other lines retain their line breaks. Edits use the complete local document. History, diagnostics and other file snippets are independent of the radius.

The same request can include up to 90 recent edits across files, plus up to 10 current errors and 10 still unresolved errors seen in the active file in the last 20 seconds. Cursor's background configuration controls whether other visible editors and files viewed in the last 15 minutes are included. Previous views can supply just their paths and ranges or also the visible text. The extension uses editor buffers and the last observed view for closed files. It keeps this context in memory for the current window and clears it on sign-out or when editor suggestions are disabled. Background context follows the language, size and file exclusions. Terminal requests carry no editor context.

The user setting `cursorTab.editor.excludeGlobs` defaults to `**/.env*`, `**/*.pem`, `**/*.key`, `**/*.cert`, `**/*.crt`, `**/.dev.vars` and `**/secrets.yml`. Your list replaces these patterns immediately. Set it to `[]` to disable file exclusions. Patterns match the path returned by VS Code. Files such as SSH private keys may fall outside the defaults.

Browser approval is polled for up to three minutes. The extension keeps the access token in VS Code SecretStorage and never reads a Cursor profile. **Cursor Tab: Sign Out Locally** removes the local token and switches off editor suggestions. It does not revoke a browser session. There is no automatic token refresh. If access is denied, suggestions pause. Check your account's Tab access and sign in again if needed.

## Troubleshooting

- **No suggestions appear.** Check that you are signed in, the status bar shows **On**, and the window is trusted. Turn on debug logging, type in the editor and pause. A manual request bypasses the language setting. Skips appear only in the log. Look for `result=language` for a disabled language, `result=protected-file` for a matching exclusion pattern or `result=size` for a document over the limit. Try pausing other completion providers.

### Debug logging

Run **Cursor Tab: Toggle Debug Logging** or select **Debug logging** in **Cursor Tab: Options**. The same action turns it off. Enabling opens **Output → Cursor Tab** immediately. **Cursor Tab: Show Debug Log** only opens the output. Logging applies only to this window and turns off on reload or restart. The previous setting `cursorTab.verbose` is ignored. Turning logging off leaves existing output intact.

The opening `env` lines show versions, workspace trust, sign-in state, editor settings and terminal registration. If terminal suggestions only appear on demand, check `providerRegistered`, `suggest`, `quickSuggestions` and `suggestOnTriggerCharacters`. A `terminal-suggestion` result confirms a handoff to VS Code. The extension cannot observe whether the terminal menu appeared. For `terminal-filtered`, check `reason` for issues such as `multiline` or `replacement`.

Each request has a local number, trigger, elapsed milliseconds, HTTP status when available, frame counts, candidates and edits. `no-frames` means only the stream ending arrived. `cursor-only` indicates a cursor target without an edit. Look for `jump-ready`, `jump-accepted` or `jump-skipped` and the related `jump` request. `no-text` indicates other frames without text. `empty-text` and `unchanged` indicate no applicable change. For failures check `stage`. An `inline` result means an inline suggestion was requested from VS Code. Display still depends on the editor.

The editor and terminal share an HTTP/2 connection for the same account in one window. It closes after 30 seconds idle. `connection=new` or `connection=reused` identifies the session used for a request. `headersMs`, `firstEditMs`, `firstPresentMs` and `ms` measure elapsed time from request start to the response headers, first complete candidate with a text field, first preview request and completion of processing. These times exclude the editor debounce. `firstShownMs` comes from the optional inline display callback and may arrive after the result line. A dash means no measurement was available.

`chars` and `sentChars` show the original and transmitted text lengths in UTF-16 units. For automatic editor suggestions, `debounceMs` measures the wait after typing and `inputToShownMs` includes it through the first display callback. Terminal timings start at provider invocation and include its debounce. `connectMs` measures new connection setup. `firstDataMs` measures time to the first response body chunk. Known network errors include a code such as `ECONNRESET`.

Follow `event=preview` through trigger, handoff, display and dismissal. `visibility=unavailable` means there is no display callback. `edit=2/3` identifies the second edit of three. The total is `?` while streaming. `edit-matched` can also mean you typed the same text. Only a confirmed acceptance logs `accepted`. Follow `continuation start parent=12` back to request #12.

Match entries by request number. The caret and inclusive line spans are one-based. Parentheses show text lengths. Edit offsets are zero-based UTF-16 positions in each successive document. For example, `candidate=2 issue=overlap` indicates a conflicting second range. If a later range overlaps, extends past the document or lacks text, `fallback=caret` indicates that only verified consecutive insertions starting at the caret are offered. The rest are discarded. `inline-provided` records a handoff to VS Code. With the inline completions proposal enabled, `inline-shown` records VS Code reporting that it showed the suggestion.

Logs omit source, paths, commands, suggestion contents, tokens and raw errors. Turning logging off stops new entries without erasing prior output.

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

The Kotlin Multiplatform core maintains versioned document mirrors, builds edit history, clips large files and maps streamed replacements to UTF-16 edits. VS Code runs this work in a bundled Node worker. After the initial snapshot the extension sends local edits to the worker, resynchronizing if a version is missed. Each prediction still sends its usual context to Cursor. No separate service or runtime is required.

Rebuild the JS distribution after changing Kotlin. The JVM adapter runs the same engine on a coroutine dispatcher. A JetBrains plugin is planned.

## Acknowledgements

Thanks to the [Cursor](https://cursor.com/) team for building Cursor Tab. The way Tab lets you accept a suggestion and jump to the next edit inspired this project.

Thanks to these projects for the protocol examples, editor interaction ideas and browser login flow, respectively.

- [neocursor.nvim](https://github.com/teocns/neocursor.nvim)
- [Unify Chat Provider (UCP)](https://github.com/smallmain/vscode-unify-chat-provider)
- [pi-cursor-oauth](https://github.com/kenryu42/pi-cursor-oauth)

Independent community project. No affiliation with Cursor. [MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.txt)

## Roadmap

- [ ] Support Cursor File Sync with versioned incremental updates after initial synchronization.
