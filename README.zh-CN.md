# Cursor Tab

[English](README.md) · [下载 VSIX](https://github.com/Issacy/cursor-tab/releases/latest) · [所有版本](https://github.com/Issacy/cursor-tab/releases)

在 **VS Code 桌面版**中使用 Cursor Tab 的非官方插件。按 Tab 接受行内补全，也可以在当前文件内或跨文件跳到下一处修改，预览后再应用。使用有 Tab 权限的 Cursor 账号在浏览器中登录即可，无需安装 Cursor 编辑器、Java、Node.js 或部署代理服务。

![VS Code 在原代码旁预览多行 Bash 修改](docs/inline-edit.png)

*这是 VS Code 原生编辑预览的实测截图，使用模拟建议。该预览需要启用可选的实验性 API。*

## 安装与更新

请使用 VS Code 1.100 或更高版本的桌面版。使用远程工作区时，只需在本机安装 Cursor Tab 并登录。编辑远程文件或使用远程终端补全时，插件仍使用本机的登录凭据和网络发送请求。

### 手动安装

从[最新版本](https://github.com/Issacy/cursor-tab/releases/latest)的 Assets 下载 `.vsix` 文件，在扩展视图中选择 **… → 从 VSIX 安装…**，选中下载的文件。升级时重复以上操作。

### 通过 VSIX Manager 安装

安装 [VSIX Manager](https://marketplace.visualstudio.com/items?itemName=zokugun.vsix-manager)，将以下配置合并到用户 `settings.json`。如果已有 `vsix.extensions` 数组，请在其中追加这一项，保留其他条目。同步时，列表中遗漏的已接管扩展可能会被卸载。

```json
{
  "vsix.extensions": ["github:Issacy/cursor-tab"],
  "vsix.restart.mode": "reload-windows"
}
```

- **首次安装** — 按 F1，运行 **VSIX Manager: Synchronize extensions**，通过[内置 GitHub 源](https://github.com/zokugun/vscode-vsix-manager#github)安装最新发布版。
- **后续更新** — 运行 **VSIX Manager: Update only installed extensions**。仅添加上述配置不会定时检查更新。

**为什么建议重载窗口？** 在 VS Code 1.151.0 中，覆盖安装 VSIX 后仅选择「重新启动扩展」，命令名称可能仍显示为英文。上面的 `vsix.restart.mode` 是可选项，适用于所有由 VSIX Manager 管理的扩展。设为 `reload-windows` 后，管理器在判断需要重启时会重载窗口。

同步前的确认框只提示可能重载，点确认后窗口没有刷新也属正常。若命令语言仍不对，按 F1 运行 **Developer: Reload Window**（开发人员: 重新加载窗口）。

<details>
<summary>已手动安装 Cursor Tab，如何让 VSIX Manager 接管？</summary>

VSIX Manager 0.13.0 接管时按扩展 ID 匹配本机安装。GitHub 条目写的是仓库名，直接同步可能仍显示 `unmanaged`。

1. 在 `vsix.extensions` 中，暂时将 Cursor Tab 这一项写成 `"Issacy.cursor-tab"`，保存设置。
2. 运行 **VSIX Manager: Adopt unmanaged extensions**。核对弹窗中的扩展列表，确认包含 `Issacy.cursor-tab` 后再同意接管。
3. 将这一项改回 `"github:Issacy/cursor-tab"`，保存后运行 **VSIX Manager: Update only installed extensions**，从 GitHub Releases 检查更新。

</details>

<details>
<summary>GitHub 返回 403 (rate limit exceeded) 怎么办？</summary>

[GitHub REST API 的匿名额度](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)为每个公网出口 IP 每小时 60 次请求。共用代理或 VPN 的用户会共享这份额度。可以等待额度重置、手动安装，或使用令牌认证，通常每个账号每小时可请求 5,000 次。

1. 创建[细粒度个人访问令牌](https://github.com/settings/personal-access-tokens/new)，只需公开仓库的只读权限。在每台机器上将令牌保存为用户环境变量 `VSIX_GITHUB_TOKEN`，避免把令牌写进 `settings.json`。
2. 完全退出并重新启动 VS Code，让扩展读取新的环境变量。VSIX Manager 0.13.0 不会自动使用 VS Code 已登录的 GitHub 账号。读不到环境变量时，请求仍会走匿名额度。
3. 将下面的源合并到 `vsix.sources`，把 `vsix.extensions` 中的 `github:Issacy/cursor-tab` 改为 `gh:Issacy/cursor-tab`，然后重试安装或更新命令。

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

## 快速开始

**启用前请注意**，编辑器请求会将**当前文件的内容（包括未保存的修改）**、文件路径、语言和光标位置发给 Cursor。小文件发送全文，大文件的裁剪规则见下文。请求还可能包含近期编辑（包括已删除的内容）、错误诊断和其他文件的可见片段。编辑器补全默认关闭。开启后对所有受信任的窗口生效，包括远程和虚拟工作区。处理敏感代码前请先关闭补全。

1. 在受信任的窗口中打开文件或新建文档。首次启动时可以跳过实验性 API 授权，编辑器补全仍然可用。授权前请先阅读[可选的 VS Code API](#可选的-vs-code-api)。
2. 按 F1，运行 **Cursor Tab: 通过浏览器登录**，在浏览器中批准登录。
3. 如果状态栏显示「已关闭」，点击它，阅读提示并确认启用编辑器补全。如果已经显示「已开启」，可以直接开始输入。
4. 确认 VS Code 已启用行内建议。输入几个字符后停顿 250 毫秒，或运行 **Cursor Tab: 请求补全**。

插件使用非官方协议。即使登录成功，服务端也可能拒绝补全请求。单独打开的文件和未命名文档也能补全，插件使用 VS Code 返回的路径，项目内为相对路径，项目外可能为绝对路径。

## 使用补全

| 场景 | 操作 |
| --- | --- |
| 光标处出现灰字 | 按 **Tab** 接受。输入匹配的前缀，或逐词、逐行接受时，会保留剩余建议。 |
| 当前文件的其他位置有修改建议 | 按 **Tab** 跳转，确认后再按 **Tab** 应用。光标已在修改位置时，按一次即可应用。 |
| 出现 `Tab → lib/callee.ts:42` 等提示 | 按提示的快捷键跳转到目标行的首个非空字符。跳转后可以预览新建议，再决定是否接受。 |
| 下一处修改或跳转提示 | 按提示的快捷键操作。普通修改建议在光标前只有空白时保留 **Tab** 缩进，可用 **Ctrl+Alt+]**（macOS 上为 **Cmd+Alt+]**）。光标位置预测有独立的快捷键提示。 |
| 不需要当前建议 | 按 **Esc** 取消建议或等待中的请求。已接受的修改可逐次撤销。原生补全列表和代码片段导航优先。 |

一次请求可以返回多处修改。第一条完整建议到达后就可以接受，后续建议会继续接收。同文件或跨文件跳转提示可以单独出现，也可以在接受最后一条修改后出现。插件会在后台核对目标文件，按提示的快捷键才切换焦点，已分屏显示的文件会复用原分屏。接受修改后，若 Cursor 明确要求续预测且目标已在分屏中显示，插件会提前请求目标文件的建议。其他情况等跳转后再请求。没有跳转目标时，接受最后一条修改后继续在当前文件预测。若续预测没有建议，接受后 2 秒内光标所在行或相邻行出现新错误，可再请求一次。移开光标或输入与建议不匹配的内容会丢弃待处理的修改。

单纯移动光标不会主动请求建议。加载目标或切换编辑器超过 3 秒时，插件会显示非阻塞警告并继续等待。

运行 **Cursor Tab: 选项** 可以切换编辑器补全、终端补全、排除 Copilot 补全、实验性 API 授权提醒和调试日志。命令与菜单支持简体中文和英文。

## 可选的 VS Code API

首次启动时选择 **启用**，也可以稍后运行 **Cursor Tab: 启用实验性 API**。确认后，插件会把安装目录中的 `product.json` 备份到扩展存储目录，为自身添加 `inlineCompletionsAdditions` 和 `terminalCompletionProvider` 两项授权。如果 Windows 拒绝写入，系统会弹出用户账户控制（UAC）窗口，请求授权 Windows PowerShell 以管理员权限完成这一次更新。VS Code 本身的权限保持不变。你也可以取消，稍后重试。更新成功后，在提示框中选择 **退出 VS Code** 会关闭全部窗口，之后请手动重新启动 VS Code。选择 **稍后** 可以继续工作，等下次完全退出再启动时生效。更新 VS Code 后可能需要重新授权。选 **不再提示** 可以关闭 `cursorTab.remindProposedApi`。如果安装目录只读，可完全退出后尝试通过 `code --enable-proposed-api=issacy.cursor-tab` 启动。不同版本的 VS Code 对实验性 API 的支持可能有差异。

- **原生修改预览**。启用 `inlineCompletionsAdditions` 和行内建议后，VS Code 直接在编辑器中显示差异。未启用时，悬停在建议上可查看修改前后的代码，跳转到长文本或多行修改时会自动打开浮窗。语法高亮取决于文件语言和主题。
- **排除 Copilot**。获得行内补全 API 权限后，`cursorTab.excludeCopilot` 默认开启。当前文档启用 Cursor Tab 补全时会排除 Copilot 的行内补全和下一处编辑。关闭编辑器补全后解除排除，保留原有 Copilot 设置。
- **终端补全**。默认关闭。登录后在受信任的窗口执行 **Cursor Tab: 切换终端补全**。它会切换用户设置 `cursorTab.terminal.enabled`，重启后保留，独立于编辑器开关。确保已开启 VS Code 的 Shell 集成和 `terminal.integrated.suggest.enabled`。新建集成 PowerShell 或 Bash 终端，输入 `git lo` 后按 Ctrl+Space，在原生建议列表里找 **Cursor Tab**，按 Tab 插入。执行前请检查整条命令。建议保持 `terminal.integrated.suggest.runOnEnter` 为 `never`，避免回车接受时直接执行。

终端请求会发送**当前命令行及参数**、光标位置、模拟文件名和 Shell 语言，不额外附带终端输出、历史记录或工作目录。只展示光标处的单行插入建议。**命令行会原样发送，包含其中的密码和令牌。** 输入凭据前请关闭终端补全。实际建议取决于 Shell 集成、网络延迟和模型返回结果。

## 数据与账号

`cursorTab.editor.enabledLanguages` 独立控制自动行内补全和下一处编辑建议，不读取 GitHub Copilot 的设置。默认值为 `{ "*": true, "plaintext": false, "markdown": false, "scminput": false }`。具体的 VS Code 语言 ID 优先于 `*`。**Cursor Tab: 请求补全** 只绕过语言限制，接受最后一条建议后，仅在启用了自动补全的语言中继续预测。

用户设置 `cursorTab.editor.debounceMs` 控制停止输入后等待多久再自动请求补全，默认 250 毫秒，设为 `0` 表示不等待。手动请求和接受建议后的续预测仍立即触发，终端补全的等待时间不变。

等待补全时可以继续输入。插件在内存中最多跟踪 5 条尚未展示的预测，每条最多匹配 6 次连续的同行插入。匹配成功时只展示剩余修改。如果在防抖结束前命中，就能省去下一次请求。未命中时仍按原定时间请求。按 Esc、切换编辑器或发生不兼容的编辑都会丢弃候选。调试日志中可查看 `event=cache-hit`。

| 编辑器设置 | 默认值 | 生效范围 |
| --- | ---: | --- |
| `cursorTab.editor.maxFileChars` | 5,000,000 | 下限为裁剪阈值，上限为 5,000,000。超过上限的文件跳过。旧值 0 按 5,000,000 处理。 |
| `cursorTab.editor.largeFileThresholdChars` | 50,000 | 1～50,000，达到阈值时裁剪请求正文。 |
| `cursorTab.editor.largeFileContextRadius` | 300 | 0～300 行。0 只保留光标所在行的正文。 |

长度按 UTF-16 代码单元计算，包含换行符。小于阈值时发送全文。正半径保留最多两倍半径的正文，靠近首尾时向另一侧补足。其余行只保留换行符。插件始终用完整文档定位修改。正文半径不影响编辑历史、诊断和其他文件片段。

同一次补全请求可带上跨文件的最近 90 条编辑，以及当前文件最多 10 条错误和最近 20 秒内仍未解决的最多 10 条错误。Cursor 下发的配置决定是否附带其他分屏和最近 15 分钟浏览过的文件。历史视图可只提供路径和行号，也可包含当时可见的代码。插件从编辑器缓冲区读取内容，文件关闭后沿用最后记录的视图。上下文只保留在当前窗口的内存中，退出登录或关闭编辑器补全时清空。后台收集沿用语言、文件大小和文件排除设置。终端请求不带编辑器上下文。

用户设置 `cursorTab.editor.excludeGlobs` 默认排除 `**/.env*`、`**/*.pem`、`**/*.key`、`**/*.cert`、`**/*.crt`、`**/.dev.vars` 和 `**/secrets.yml`。自定义列表会立即替代默认规则，设为 `[]` 可关闭文件排除。插件按 VS Code 返回的文件路径匹配。默认规则无法覆盖所有敏感文件，例如部分 SSH 私钥。

插件最多等待浏览器授权三分钟，仅将访问令牌存入 VS Code SecretStorage，不读取本机 Cursor 配置。**Cursor Tab: 退出本地登录** 删除本地令牌并关闭编辑器补全，浏览器会话仍保留。当前不自动刷新令牌。服务端拒绝访问时，插件暂停补全，请检查账号的 Tab 权限，必要时重新登录。

## 常见问题

- **看不到建议**。检查是否已登录、状态栏是否显示「已开启」，并确认当前窗口受信任。打开调试日志，在编辑器里输入几个字符后停顿一下。手动请求会绕过语言设置。跳过原因只记录在日志里，`result=language` 表示当前语言未开启自动补全，`result=protected-file` 表示命中排除规则，`result=size` 表示超过文件长度上限。如果同时使用多个补全插件，可以先暂停其他插件。

### 调试日志

运行 **Cursor Tab: 切换调试日志**，或在 **Cursor Tab: 选项** 中选择「调试日志」。开启时自动显示「输出 → Cursor Tab」，再次切换即可关闭，已有输出保留。**Cursor Tab: 显示调试日志** 只打开输出面板。调试日志仅在当前窗口生效，重载窗口或重启后自动关闭。旧设置 `cursorTab.verbose` 不再生效。

开头的 `env` 行记录版本、工作区信任状态、登录状态、编辑器设置和终端注册情况。终端只能手动触发时，先看 `providerRegistered`、`suggest`、`quickSuggestions` 和 `suggestOnTriggerCharacters`。`terminal-suggestion` 表示已将结果交给 VS Code，插件无法确认终端菜单是否弹出。`terminal-filtered` 后的 `reason` 会说明过滤原因，例如多行内容 `multiline` 或替换已有文字 `replacement`。

每次请求有独立编号，记录触发方式、耗时（毫秒）、可用的 HTTP 状态码、响应帧数、候选数量和实际编辑数。日志不记录源码、路径、命令内容、补全文本、凭据或原始错误信息。

- `no-frames` 表示只收到了结束帧。`cursor-only` 表示有光标预测但没有编辑建议。`jump-ready`、`jump-accepted` 和 `jump-skipped` 分别表示已提示、已跳转和已跳过，`jump` 请求对应目标文件的续预测。`no-text` 表示收到了其他帧但没有补全文本。
- `empty-text` 和 `unchanged` 表示文本为空或与原文一致，没有可应用的更改。
- 请求失败时查看 `stage`。`inline` 表示已请求 VS Code 显示行内建议，实际显示还取决于编辑器。

同一窗口内，编辑器和终端使用同一登录凭据时会复用 HTTP/2 连接，空闲 30 秒后关闭。`connection=new` 表示新建连接，`connection=reused` 表示复用。`headersMs`、`firstEditMs`、`firstPresentMs`、`ms` 分别记录从请求开始到收到响应头、收齐首条带文本字段的候选、首次请求显示建议和处理完毕的耗时，不包含输入后的防抖等待。`firstShownMs` 由可选的行内建议显示回调记录，可能比结果行晚出现。`-` 表示当时没有对应的测量值。

`chars` 和 `sentChars` 分别记录原文和实际发送的正文长度，单位为 UTF-16 代码单元。编辑器自动补全的 `debounceMs` 是停止输入后的等待时间，`inputToShownMs` 包含这段等待，计时到首次收到显示回调。终端从 VS Code 调用插件时开始计时，包含终端防抖。`connectMs` 记录新建连接的耗时，`firstDataMs` 记录到收到首个响应数据块的耗时。能识别的网络错误会附带 `ECONNRESET` 等错误码。

从 `event=preview` 可以追踪建议的触发、交付、显示和消失。`visibility=unavailable` 表示没有显示回调。`edit=2/3` 表示三处编辑中的第二处，流式响应尚未结束时总数显示为 `?`。手动输入相同文字也会产生 `edit-matched`，只有确认接受才会记录 `accepted`。`continuation start parent=12` 表示这次续预测来自第 12 号请求。

按请求编号查看关联记录。光标和候选行范围从 1 开始，括号内是文本长度。编辑偏移量从 0 开始，单位为 UTF-16 码元，按依次接受后的文本计算。后续建议出现范围重叠、越界或缺少文本时，`fallback=caret` 表示仅保留从光标开始且验证通过的连续插入，丢弃出错的建议及其后续内容。`inline-provided` 表示已将行内建议交给 VS Code。启用行内补全实验性 API 后，`inline-shown` 表示 VS Code 报告已显示该建议。

## 本地构建

开发需要 JDK 17、Node.js 22.12+ 和 npm。Windows 下第一条命令使用 `.\gradlew.bat`。

```sh
./gradlew :core:allTests :core:jsNodeProductionLibraryDistribution
cd vscode
npm ci
npm test
npm run package
```

在 `vscode/` 下执行 `npm run icons`，可以用 `assets/` 中的矢量图形重新生成扩展图标和状态栏单色字体。

Kotlin Multiplatform 核心负责维护文档版本、生成编辑历史、裁剪大文件上下文，并把流式返回的修改转换为 UTF-16 编辑操作。VS Code 插件在随包提供的 Node 工作线程中执行这些计算。首次同步全文后，扩展宿主只向工作线程发送本地编辑增量，遇到版本跳号会重新同步。每次预测仍按原有规则向 Cursor 发送上下文。无需额外安装运行环境或启动服务。

修改 Kotlin 后需要重新生成 JS 产物。JVM 端通过协程调度器在后台运行同一套核心逻辑，JetBrains 插件仍在规划中。

## 致谢

感谢 [Cursor](https://cursor.com/) 团队打造了 Cursor Tab。用 Tab 键接受建议、跳到下一处修改的体验，正是这个项目的灵感来源。

感谢以下项目分别提供协议示例、编辑器交互设计参考和浏览器登录流程参考。

- [neocursor.nvim](https://github.com/teocns/neocursor.nvim)
- [Unify Chat Provider (UCP)](https://github.com/smallmain/vscode-unify-chat-provider)
- [pi-cursor-oauth](https://github.com/kenryu42/pi-cursor-oauth)

本项目独立开发，与 Cursor 官方无隶属关系。[MIT 许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.txt)

## 路线图

- [ ] 支持 Cursor File Sync，首次同步后按文件版本发送增量修改。
