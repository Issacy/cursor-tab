<h1 align="center"><img src="vscode/assets/icon.png" width="40" height="40" align="top" alt=""> Cursor Tab</h1>

[English](README.md) · [下载 VSIX](https://github.com/Issacy/cursor-tab/releases/latest) · [所有版本](https://github.com/Issacy/cursor-tab/releases)

面向 VS Code 的非官方 Cursor Tab 扩展，支持行内补全（Fill-in-the-Middle，FIM）、下一处编辑建议（Next Edit Suggestions，NES）和跨文件导航。

**运行要求**　VS Code 桌面版 1.100+ 和具备 Tab 权限的 Cursor 账号。无需安装 Cursor 编辑器、Java 或 Node.js，也无需部署服务。

![VS Code 中的多行 Bash 编辑差异预览](docs/inline-edit.png)

*NES 原生差异预览（模拟数据），需启用 [VS Code Proposed API](#vs-code-proposed-api)。*

## 安装与更新

以下两种安装方式**任选其一**。使用远程工作区时，仅需在本机安装扩展并登录。

<details>
<summary>手动安装与更新 VSIX</summary>

从 [GitHub Releases](https://github.com/Issacy/cursor-tab/releases/latest) 下载 `.vsix`，在扩展视图选择 **… → 从 VSIX 安装…**。更新时安装新版 VSIX。

</details>

<details>
<summary>通过 VSIX Manager 安装与更新</summary>

安装 [VSIX Manager](https://marketplace.visualstudio.com/items?itemName=zokugun.vsix-manager)，将以下配置合并到用户级 `settings.json`。若已有 `vsix.extensions`，请追加条目。同步时，管理器可能卸载列表中缺失的受管扩展。

```json
{
  "vsix.extensions": ["github:Issacy/cursor-tab"],
  "vsix.restart.mode": "reload-windows"
}
```

在命令面板（<kbd>F1</kbd>）中按需执行以下命令。此配置不启用定时更新。

| 操作 | 命令 |
| --- | --- |
| 从[内置 GitHub 源](https://github.com/zokugun/vscode-vsix-manager#github)安装最新版本 | **VSIX Manager: Synchronize extensions** |
| 仅更新已安装的受管扩展 | **VSIX Manager: Update only installed extensions** |

**窗口重载与命令本地化**

在 VS Code 1.151.0 中，升级后仅重启扩展宿主可能导致命令名称显示为英文。可选设置 `vsix.restart.mode` 适用于所有受管扩展。设为 `reload-windows` 后，管理器仅在需要重启时重载窗口。若命令语言仍与界面不一致，可手动执行 **Developer: Reload Window**（开发人员: 重新加载窗口）。

**接管手动安装的扩展**

VSIX Manager 0.13.0 以扩展 ID 识别本地安装，以仓库名查找更新。若同步后 Cursor Tab 仍标记为 `unmanaged`，按以下步骤接管。

1. 将 `vsix.extensions` 中的 Cursor Tab 条目暂时改为 `"Issacy.cursor-tab"` 并保存。
2. 执行 **VSIX Manager: Adopt unmanaged extensions**，核对列表中的 `Issacy.cursor-tab` 并确认接管。
3. 将条目恢复为 `"github:Issacy/cursor-tab"` 并保存，执行 **VSIX Manager: Update only installed extensions**。

**GitHub API 限流（`403 rate limit exceeded`）**

[GitHub REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) 对匿名请求的限制为每个公网 IP 每小时 60 次。同一代理或 VPN 出口共享该额度。达到上限后，可等待额度重置、手动安装 VSIX，或使用个人访问令牌认证（通常为每个账号每小时 5,000 次）。

1. 创建仅具备公开仓库只读权限的[细粒度个人访问令牌](https://github.com/settings/personal-access-tokens/new)，在每台机器上将令牌保存为用户环境变量 `VSIX_GITHUB_TOKEN`。请勿将令牌写入 `settings.json`。
2. 完全退出并重启 VS Code 以加载环境变量。VSIX Manager 0.13.0 不复用 VS Code 的 GitHub 登录凭据。环境变量缺失时，请求仍使用匿名额度。
3. 合并以下源配置，将原条目替换为 `gh:Issacy/cursor-tab`，重新执行安装或更新命令。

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

> **数据发送范围**　编辑器补全默认关闭，启用后对所有受信任的窗口生效，包括远程和虚拟工作区。Cursor 会收到当前文件内容（含未保存的修改），也可能收到已删除的文本和其他文件片段。处理敏感内容前请关闭补全。[详情](#数据与账号)

1. 在受信任的窗口中打开代码文件，确保已启用 VS Code 行内建议。基础补全无需 Proposed API。
2. 打开命令面板（<kbd>F1</kbd>），执行 **Cursor Tab: 通过浏览器登录**，在浏览器中完成授权。
3. 若状态栏显示 **已关闭**，单击该项并确认启用编辑器补全。
4. 编辑代码或执行 **Cursor Tab: 请求补全** 触发预测。按 <kbd>Tab</kbd> 接受行内建议。

## 编辑器补全与导航

FIM 和 NES 共用一次 `StreamCpp` 请求。光标处的插入显示为行内补全，其他编辑显示为差异预览。导航提示仅用于移动光标，不修改代码。

| 功能 | 快捷键 | 行为 |
| --- | --- | --- |
| 行内补全（FIM） | <kbd>Tab</kbd> | 插入建议文本。逐词、逐行接受或输入匹配的前缀后，保留剩余建议。 |
| 下一处编辑建议（NES） | <kbd>Tab</kbd> | 定位并预览差异，再按一次应用修改。光标已在目标位置时直接应用。 |
| 光标位置预测（Cursor Prediction） | <kbd>Tab</kbd> | 跳转至目标行的首个非空白字符，支持相邻行和跨文件导航。 |
| 取消 | <kbd>Esc</kbd> | 关闭预览并取消待处理的请求。已应用的修改可逐次撤销。 |

建议列表和代码片段导航优先使用 <kbd>Tab</kbd>。NES 和跳转提示在行首及缩进区域同样可用。按 <kbd>Esc</kbd> 取消建议后，<kbd>Tab</kbd> 恢复编辑器默认行为。

未启用原生差异预览时，悬停可查看修改前后的代码。跳转到长文本或多行编辑时，扩展自动打开预览浮窗。

<details>
<summary>流式预测、跨文件导航与建议缓存</summary>

- **流式响应**　一次响应可包含多处编辑和跳转。扩展可在响应结束前显示首条编辑建议。移开光标或输入不匹配的内容会取消剩余建议。仅移动光标不会触发新请求。
- **跳转规则**　连续多个跳转目标只提示第一个。接受跳转后，扩展会跳过后续跳转，直到出现下一处实际编辑。该规则也适用于跳转后的预测请求。接受的编辑若增删了代码行，扩展会相应调整同一文件中后续目标的行号。
- **连续预测**　同一文件内跳转时，扩展优先复用队列中的编辑建议。若无可复用的建议，则在目标位置请求预测。接受最后一处编辑后，若没有待确认的跳转，扩展也会自动请求下一次预测。
- **跨文件导航**　接受 `Tab → lib/callee.ts:42` 后，扩展会打开目标文件并定位到第 42 行。若该文件已在分屏中打开，扩展会切换到对应分屏，并可按 Cursor 的要求在接受前一处编辑时提前请求预测。打开文件超过 3 秒时，扩展显示警告并继续等待。
- **诊断触发**　若后续请求未返回编辑，且接受编辑后 2 秒内光标所在行或相邻行出现新错误，扩展可重试一次。
- **建议缓存**　扩展最多保留 5 条尚未展示的预测，每条最多跟踪 6 次同行插入。若输入在下一次请求前匹配已有预测，扩展直接显示剩余内容。按 <kbd>Esc</kbd>、切换编辑器或执行不兼容的编辑会清空缓存。

</details>

## VS Code Proposed API

以下功能取决于 VS Code 版本及 Proposed API 授权状态。

| Proposed API | 功能 |
| --- | --- |
| `inlineCompletionsAdditions` | 提供原生差异预览。可在 Cursor Tab 生效的文档中排除 GitHub Copilot 的行内补全和 NES，保留 Copilot 原有设置。 |
| `terminalCompletionProvider` | 将 Cursor Tab 接入集成终端的原生建议列表。终端补全需单独启用。 |

1. 首次启动时选择 **启用**，或执行 **Cursor Tab: 启用 Proposed API**。
2. 确认写入。扩展将 VS Code 安装目录下的 `product.json` 备份至扩展存储目录，仅修改 Cursor Tab 的授权项。Windows 可能要求通过用户账户控制（UAC）为本次写入提升 PowerShell 权限。
3. 选择 **退出 VS Code** 并重新启动。选择 **稍后** 则在下次完全重启时生效。

VS Code 更新后可能需要重新授权。若安装目录只读，可完全退出后尝试 `code --enable-proposed-api=issacy.cursor-tab`。

## 终端补全

终端补全的开关独立于编辑器补全，重启后保留。VS Code 决定建议列表的触发时机，Cursor Tab 不额外注册触发字符。

> **命令行隐私**　Cursor 会收到完整命令行，含参数中的密码和令牌。输入敏感命令前请关闭终端补全。

1. 授予 `terminalCompletionProvider` 权限，启用 VS Code 的 Shell 集成和 `terminal.integrated.suggest.enabled`。
2. 登录后，在受信任的窗口中执行 **Cursor Tab: 切换终端补全**。
3. 新建 PowerShell 或 Bash 终端，输入 `git lo`，按 <kbd>Ctrl+Space</kbd> 打开建议列表。选中 Cursor Tab 的建议后按 <kbd>Tab</kbd> 插入。

每次请求最多提供一条建议。扩展按响应顺序选取原始光标处的第一条有效插入，仅保留首行。替换操作、其他位置的编辑，以及首行为空白或含控制字符的插入均会跳过。光标后已有的参数保持不变。

建议将 `terminal.integrated.suggest.runOnEnter` 设为 `never`，避免按回车接受建议时直接执行命令。

## 设置

通过 **Cursor Tab: 选项** 切换常用功能，或在 VS Code 用户设置中搜索 `cursorTab`。命令与菜单支持简体中文和英文。

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `cursorTab.editor.enabled` | `false` | 全局启用 FIM 和 NES，适用于工作区文件、独立文件和未命名文档。 |
| `cursorTab.terminal.enabled` | `false` | 启用集成终端补全。 |
| `cursorTab.excludeCopilot` | `true` | 在已授权 `inlineCompletionsAdditions` 的编辑器中排除 Copilot 补全。 |
| `cursorTab.remindProposedApi` | `true` | 启动时提示缺失的 Proposed API 授权。选择「不再提示」可关闭提醒。 |
| `cursorTab.editor.debounceMs` | `250` | 编辑器自动补全与终端补全共用的防抖时间（毫秒）。`0` 表示立即请求。编辑器手动请求和接受建议后的连续预测不受影响。 |

两端请求均在防抖结束后开始计时，超时为 10 秒。单处撤销和重做按普通编辑触发预测。多光标、有选区或一次修改多处时跳过自动预测。

### 语言与文件排除规则

`cursorTab.editor.enabledLanguages` 按 VS Code 语言 ID 控制自动补全，具体语言优先于 `*`，独立于 Copilot。默认对纯文本、Markdown 和源代码管理输入框关闭自动补全。手动请求仅绕过语言限制，接受建议后仍遵循该语言的自动补全设置。

`cursorTab.editor.excludeGlobs` 按文件路径匹配，对自动和手动请求均生效。自定义列表替换全部默认规则，`[]` 表示不排除任何文件。默认规则无法覆盖所有敏感文件，例如部分 SSH 私钥。

**默认配置**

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

### 文件长度与上下文窗口

长度按 UTF-16 代码单元计算，包含换行符。低于阈值时发送全文，达到阈值后裁剪正文，超出上限则跳过请求。

| 设置 | 默认值 | 取值范围与行为 |
| --- | ---: | --- |
| `cursorTab.editor.maxFileChars` | 5,000,000 | 文件长度上限，取值为裁剪阈值至 5,000,000。旧配置中的 `0` 按最大值处理。 |
| `cursorTab.editor.largeFileThresholdChars` | 50,000 | 正文裁剪阈值，范围为 1～50,000。 |
| `cursorTab.editor.largeFileContextRadius` | 300 | 上下文半径，范围为 0～300 行。`0` 仅保留光标所在行的正文。 |

半径大于 0 时，窗口最多包含两倍半径的正文（默认 600 行），靠近文件首尾时向另一侧补足。窗口外仅保留换行符。扩展仍按本地全文定位编辑。该设置不限制编辑历史、诊断信息或其他文件片段。

## 数据与账号

### 请求内容

扩展使用本机凭据和网络向 Cursor 发送请求，远程工作区同样适用。

| 数据来源 | 发送内容 |
| --- | --- |
| 当前文档 | 正文（含未保存的修改）、路径、语言和光标位置。工作区外的文件可能使用绝对路径。 |
| 编辑历史 | 最近的跨文件编辑，最多 90 条，可能包含已删除的文本。 |
| 错误诊断 | 当前文件最多 10 条错误，以及最近 20 秒内记录且尚未解决的最多 10 条错误。 |
| 其他文档 | 根据 Cursor 下发的配置，可包含其他分屏和最近 15 分钟内浏览过的文件的路径、行号及可见代码。 |
| 集成终端 | 当前命令行、光标位置、模拟文件名和 Shell 语言。不附带终端输出、命令历史、工作目录或编辑器上下文。 |

后台收集遵循语言、文件长度和排除规则。当前窗口的内存缓存可保留已关闭文件的最后可见片段。退出登录或关闭编辑器补全会清空缓存。

### 登录与凭据

浏览器授权超时时间为 3 分钟。扩展使用 VS Code 的 `SecretStorage` 保存令牌，不读取 Cursor 本地配置，也不自动刷新令牌。执行 **Cursor Tab: 退出本地登录** 会删除本地令牌并关闭编辑器补全，保留浏览器登录会话。

## 故障排查

执行 **Cursor Tab: 切换调试日志** 后，在「输出 → Cursor Tab」查看当前窗口的日志。再次执行该命令或重载窗口可停止记录。**Cursor Tab: 显示调试日志** 仅打开输出面板。日志不包含源码、文件路径、命令内容、建议文本、凭据或原始错误信息。

| 现象 | 诊断与处理 |
| --- | --- |
| 登录后请求被拒绝 | 检查 Tab 权限和令牌有效期。登录成功后，服务端仍可能拒绝使用非官方协议的请求。 |
| 编辑器未显示建议 | 确认窗口受信任、状态栏显示「已开启」，且编辑器为单光标、无选区。执行 **Cursor Tab: 请求补全** 并检查 `result`。 |
| 仅手动补全可用 | `result=language` 表示当前语言已禁用自动补全。检查 `cursorTab.editor.enabledLanguages`。 |
| 所有请求均被跳过 | `result=protected-file` 表示命中文件排除规则，`result=size` 表示文件超出长度上限。 |
| 终端建议列表未自动弹出 | 检查 `env` 中的 `providerRegistered`、`suggest` 和 `quickSuggestions`。若输入命令名后不再提示，请检查 `terminal.integrated.suggest.quickSuggestions` 中的 `arguments` 设置。 |

<details>
<summary>调试日志字段与事件</summary>

`env` 记录版本、登录状态、工作区信任状态和补全设置。使用请求编号关联同一请求的事件，使用 `event=preview` 跟踪预览状态。

耗时单位为毫秒，`-` 表示暂无测量值。编辑器请求从防抖结束时开始计时，终端请求从 VS Code 调用补全提供程序时开始计时。

| 字段或事件 | 含义 |
| --- | --- |
| `stage`、`http` | 请求阶段和 HTTP 状态码。网络故障可能附带 `ECONNRESET` 等错误码。 |
| `connection`、`connectMs` | HTTP/2 连接的复用状态与建连耗时。同一窗口内的同一账号共享连接，空闲 30 秒后关闭。 |
| `headersMs`、`firstDataMs`、`firstEditMs` | 从请求开始到收到响应头、首个数据块和首条完整文本候选的耗时。 |
| `firstPresentMs`、`firstShownMs`、`ms` | 从请求开始到首次提交预览、收到首次显示回调和处理完成的耗时。显示回调可能晚于结果记录。 |
| `debounceMs`、`inputToShownMs` | 防抖时间、从输入到显示回调的总耗时。 |
| `chars`、`sentChars` | 原文和发送正文的 UTF-16 长度。行列从 1 开始，偏移量从 0 开始，按已应用前序编辑的文本计算。 |
| `no-frames`、`no-text`、`empty-text`、`unchanged` | 依次表示仅收到结束帧、缺少文本字段、文本为空、内容未变化。 |
| `cursor-only`、`jump-ready`、`jump-accepted`、`jump-skipped` | 仅返回光标位置、跳转提示就绪、接受跳转、跳过跳转。 |
| `inline-provided`、`inline-shown` | 扩展已提交建议、VS Code 已确认显示。`visibility=unavailable` 表示无法获取显示回调。 |
| `edit=2/3`、`edit-matched`、`accepted` | `2/3` 表示第 2 处编辑，共 3 处。流式接收期间总数为 `?`。手动输入也可触发 `edit-matched`，仅 `accepted` 确认接受建议。 |
| `cache-hit`、`continuation start parent=12` | 命中建议缓存，或由请求 12 触发下一次预测。 |
| `fallback=caret` | 后续编辑范围冲突、越界或缺少文本时，仅保留光标处已验证的连续插入。 |
| `terminal-suggestion`、`terminal-filtered` | 终端建议已提交给 VS Code，或因 `reason` 所示原因被过滤。扩展无法确认建议列表是否显示。 |

</details>

## 开发

### 本地构建

需要 JDK 17、Node.js 22.12+ 和 npm。在仓库根目录执行以下命令。Windows 下将 `./gradlew` 替换为 `.\gradlew.bat`。

```sh
./gradlew :core:allTests :core:jsNodeProductionLibraryDistribution
cd vscode
npm ci
npm test
npm run package
```

VSIX 输出至 `vscode/`。修改 Kotlin 源码后需重新生成 Kotlin/JS 库。更新图标时在 `vscode/` 中执行 `npm run icons`。

### 核心架构

Kotlin Multiplatform（KMP）核心负责文档版本管理、编辑历史计算、上下文裁剪和编辑定位。VS Code 扩展通过 Node.js 工作线程运行 Kotlin/JS 库，JVM 端使用协程。

扩展宿主首次向工作线程发送完整文档快照，随后仅发送增量修改。版本不连续时重新同步全文。该增量同步仅发生在本机，发往 Cursor 的请求仍遵循[上下文窗口设置](#文件长度与上下文窗口)。

## 路线图

- [ ] 接入 Cursor File Sync，首次同步后按文档版本向服务端发送增量修改。
- [ ] 基于 KMP 核心的 JVM 实现开发 JetBrains 插件。

## 致谢

感谢 [Cursor](https://cursor.com/) 团队开发 Cursor Tab。本扩展的连续预测与跨文件导航参考了 Cursor 的交互设计。

- [neocursor.nvim](https://github.com/teocns/neocursor.nvim) 提供了协议示例。
- [Unify Chat Provider (UCP)](https://github.com/smallmain/vscode-unify-chat-provider) 提供了 VS Code 编辑器交互设计参考。
- [pi-cursor-oauth](https://github.com/kenryu42/pi-cursor-oauth) 提供了浏览器授权流程参考。

## 许可证与声明

本项目独立开发，与 Cursor 官方无隶属关系。

本项目的原创代码和文档采用 [MIT + NO CLAUDE 许可证（MITNC-1.0）](LICENSE)。[v0.2.30](https://github.com/Issacy/cursor-tab/blob/v0.2.30/LICENSE) 及此前发布的版本仍采用 MIT 许可证。[第三方组件](THIRD_PARTY_NOTICES.txt) 保留各自原有的许可证。
