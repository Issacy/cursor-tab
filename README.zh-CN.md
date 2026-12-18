# Cursor Tab

面向多个 IDE 的非官方 Cursor Tab 插件。

[English](README.md)

**实验版，首个版本支持桌面版 VS Code。** 通过浏览器登录，插件在 VS Code 内运行。安装 VSIX 后，无需另装 Cursor、Java、Node.js 或部署代理服务。插件使用非官方协议，真实账号登录和 Tab 服务尚未联调。即使登录成功，服务端也可能拒绝补全请求。

## 使用方法

1. 在扩展面板的菜单中选择「从 VSIX 安装」，选取本地构建的 `vscode/cursor-tab-0.2.15.vsix`。
2. 在受信任的本地文件夹中打开代码文件，运行 **Cursor Tab: 通过浏览器登录**，在浏览器中批准登录。等待期间可以在 VS Code 取消。
3. 点击状态栏右侧标有「已关闭」的箭头图标，或运行 **Cursor Tab: 切换全局编辑器补全**。确认数据提示后，所有受信任的本地项目（包括以后打开的项目）都会开启补全。重启和更新后仍然生效，再次点击即可关闭。
4. 输入后停顿 350 毫秒，或执行 **Cursor Tab: 请求补全**。测试时建议打开 VS Code 行内建议，并暂停其他补全插件。

| 建议类型 | 操作 |
| --- | --- |
| 行内补全（FIM） | 按 Tab 接受灰字。手动输入与灰字相同的前缀，或使用 VS Code 的逐词、逐行接受命令，都会保留剩余灰字和后续建议。 |
| 下一处编辑（NES） | 按 Tab 跳到箭头标记处，再按 Tab 应用修改。也可以自行移动到目标位置。 |
| 缩进 | 行首空白处的 Tab 保留给缩进。按 Ctrl+Alt+]（macOS 上为 Cmd+Alt+]）可以跳转或应用 NES。主动跳到目标位置后，再按 Tab 即可应用。 |
| 查看修改 | 启用 `inlineCompletionsAdditions` 和行内建议后，VS Code 直接在编辑器中预览修改。否则，悬停在建议上可查看修改前后的代码，跳转到长文本或多行修改时会自动打开对比浮窗。语法高亮取决于文件语言和主题。每次接受的修改都能单独撤销。 |
| 取消 | 按 Esc 取消建议或尚在等待的请求。原生补全列表和代码片段导航优先。也可运行 **Cursor Tab: 取消建议**。 |

带有明确范围的编辑建议收完整后就可以显示。按 Tab 接受时，插件会继续接收后续建议。做出不匹配的修改或移开光标会丢弃剩余建议。删除操作和没有范围的纯文本建议会等到响应结束后再显示。若请求中途失败，已接受的修改会保留。预测仅限当前文件。接受最后一条且本次响应结束后，插件会立即发送更新后的文件，再预测一次（日志中标为 `continuation`）。不会提前预取。若没有新建议，预测就此停止。

## 选项

按 Ctrl+Shift+P，运行 **Cursor Tab: 选项**。菜单会显示编辑器补全、终端补全、排除 Copilot 补全、实验性 API 授权提醒和调试日志的当前状态，选中一项即可切换。列表会原地刷新，按 Esc 关闭。编辑器补全（`cursorTab.editor.enabled`）默认关闭，退出登录时也会关闭。远程窗口和本地项目以外的文件不参与编辑器补全。菜单和命令跟随 VS Code 的显示语言，支持简体中文和英文。

## 调试日志

运行 **Cursor Tab: 切换调试日志**，或在 **Cursor Tab: 选项** 中选择「调试日志」。开启时自动显示「输出 → Cursor Tab」，再次切换即可关闭，已有输出保留。**Cursor Tab: 显示调试日志** 只打开输出面板。调试日志仅在当前窗口生效，重载窗口或重启后自动关闭。旧设置 `cursorTab.verbose` 不再生效。

每次请求有独立编号，记录触发方式、耗时（毫秒）、可用的 HTTP 状态码、响应帧数、候选数量和实际编辑数。日志不记录源码、路径、命令内容、补全文本、凭据或原始错误信息。

- `no-frames` 表示只收到了结束帧。`cursor-only` 表示有光标预测但没有编辑建议。`no-text` 表示收到了其他帧但没有补全文本。
- `empty-text` 和 `unchanged` 表示文本为空或与原文一致，没有可应用的更改。
- 请求失败时查看 `stage`。`inline` 表示已请求 VS Code 显示行内建议，实际显示还取决于编辑器。

同一窗口内，编辑器和终端使用同一登录凭据时会复用 HTTP/2 连接，空闲 30 秒后关闭。`connection=new` 表示新建连接，`connection=reused` 表示复用。`headersMs`、`firstEditMs`、`firstPresentMs`、`ms` 分别记录从请求开始到收到响应头、收齐首条带文本字段的候选、首次请求显示建议和处理完毕的耗时，不包含输入后的防抖等待。`firstShownMs` 由可选的行内建议显示回调记录，可能比结果行晚出现。`-` 表示当时没有对应的测量值。

按请求编号查看关联记录。光标和候选行范围从 1 开始，括号内是文本长度。编辑偏移量从 0 开始，单位为 UTF-16 码元，按依次接受后的文本计算。后续建议出现范围重叠、越界或缺少文本时，`fallback=caret` 表示仅保留从光标开始且验证通过的连续插入，丢弃出错的建议及其后续内容。`inline-provided` 表示已将行内建议交给 VS Code。启用行内补全实验性 API 后，`inline-shown` 表示 VS Code 报告已显示该建议。

## 可选的 VS Code API

首次启动时选择 **启用**，也可以稍后运行 **Cursor Tab: 启用实验性 API**。确认后，插件会把安装目录中的 `product.json` 备份到扩展存储目录，为自身添加 `inlineCompletionsAdditions` 和 `terminalCompletionProvider` 两项授权。第二个弹窗中选择 **退出 VS Code** 会关闭全部窗口，之后请手动重新启动 VS Code。选择 **稍后** 可以继续工作，等下次完全退出再启动时生效。更新 VS Code 后可能需要重新授权。选 **不再提示** 可以关闭 `cursorTab.remindProposedApi`。如果安装目录只读，可完全退出后尝试通过 `code --enable-proposed-api=issacy.cursor-tab` 启动。不同版本的 VS Code 对实验性 API 的支持可能有差异。

- **排除 Copilot**。获得行内补全 API 权限后，`cursorTab.excludeCopilot` 默认开启。启用编辑器补全后，当前项目文件夹内会排除 Copilot 的行内补全和下一处编辑。关闭编辑器补全后解除排除，保留原有 Copilot 设置。
- **终端补全**。默认关闭。登录后在受信任的本地窗口执行 **Cursor Tab: 切换终端补全**。它会切换用户设置 `cursorTab.terminal.enabled`，重启后保留，独立于编辑器开关。确保已开启 VS Code 的 Shell 集成和 `terminal.integrated.suggest.enabled`。新建集成 PowerShell 或 Bash 终端，输入 `git lo` 后按 Ctrl+Space，在原生建议列表里找 **Cursor Tab**，按 Tab 插入。执行前请检查整条命令。建议保持 `terminal.integrated.suggest.runOnEnter` 为 `never`，避免回车接受时直接执行。

终端请求会发送**当前命令行及参数**、光标位置、模拟文件名和 Shell 语言，不额外附带终端输出、历史记录或工作目录。只展示光标处的单行插入建议。插件会跳过空白开头、超过 512 个 UTF-16 代码单元或命中常见凭据特征的输入。过滤可能漏掉敏感内容，输入密钥前请关闭终端补全。实际建议取决于 Shell 集成、网络延迟和模型返回结果。

## 数据与账号

启用编辑器补全后，每次编辑器请求都会将当前文件的**完整内容（包括尚未保存的修改）**、相对路径、语言和光标位置发给 Cursor。不会附带其他文件或编辑历史。插件跳过超过 100,000 个 UTF-16 代码单元的文件、纯文本、日志和部分敏感路径，例如 `.env`、`.ssh` 和 `*.key`。过滤不能识别所有密钥，处理敏感代码前请先关闭补全。

插件最多等待浏览器授权三分钟，仅将访问令牌存入 VS Code SecretStorage，不读取本机 Cursor 配置。**Cursor Tab: 退出本地登录** 删除本地令牌，浏览器会话仍保留。当前不自动刷新令牌。服务端拒绝访问时，插件暂停补全，请检查账号的 Tab 权限，必要时重新登录。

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

Kotlin Multiplatform 核心把按行返回的修改转换为可按顺序执行的 UTF-16 编辑操作，测试覆盖 JVM 和 JS。VS Code 插件将 Kotlin/JS 产物与 TypeScript 一起打包。修改 Kotlin 后需要重新生成 JS 产物。JetBrains 适配器计划后续实现。

## 致谢

感谢以下项目分别提供协议示例、编辑器交互设计参考和浏览器登录流程参考。

- [neocursor.nvim](https://github.com/teocns/neocursor.nvim)
- [Unify Chat Provider (UCP)](https://github.com/smallmain/vscode-unify-chat-provider)
- [pi-cursor-oauth](https://github.com/kenryu42/pi-cursor-oauth)

本项目独立开发，与 Cursor 官方无隶属关系。[MIT 许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.txt)
