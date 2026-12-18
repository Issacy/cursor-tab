# Cursor Tab

面向多个 IDE 的非官方 Cursor Tab 插件。

[English](README.md)

**实验版，首个版本支持桌面版 VS Code。** 通过浏览器登录，插件在 VS Code 内运行。安装 VSIX 后，无需另装 Cursor、Java、Node.js 或部署代理服务。插件使用非官方协议，真实账号登录和 Tab 服务尚未联调。即使登录成功，服务端也可能拒绝补全请求。

## 使用方法

1. 在扩展面板的菜单中选择「从 VSIX 安装」，选取本地构建的 `vscode/cursor-tab-0.1.0.vsix`。
2. 在受信任的本地文件夹中打开代码文件，运行 **Cursor Tab: Sign In via Browser**，在浏览器中批准登录。等待期间可以在 VS Code 取消。
3. 点击状态栏的 **Cursor Tab: Off**，或运行 **Cursor Tab: Toggle Suggestions for This Session**。阅读数据提示并确认后生效。当前窗口一次只启用一个文件夹，插件重启后默认关闭。
4. 输入后停顿 350 毫秒，或执行 **Cursor Tab: Request Suggestion**。测试时建议打开 VS Code 行内建议，并暂停其他补全插件。

| 建议类型 | 操作 |
| --- | --- |
| 行内补全（FIM） | 光标处出现灰字后，按 Tab 插入。 |
| 下一处编辑（NES） | 状态栏会显示目标行。光标不在目标处时，先按 Tab 跳转。悬停可查看完整修改，光标在目标处时再按 Tab 应用。 |
| 一次返回多处修改 | 在同一文件中依次确认。其他编辑会丢弃剩余建议。暂不支持跨文件跳转。 |
| 放弃建议 | 按 Esc 或执行 **Cursor Tab: Dismiss Suggestion**。 |

## 数据与账号

启用后，每次请求都会将当前文件的**完整内容（包括尚未保存的修改）**、相对路径、语言和光标位置发给 Cursor。不会附带其他文件或编辑历史。插件跳过超过 100,000 个 UTF-16 代码单元的文件、纯文本、日志和部分敏感路径，例如 `.env`、`.ssh` 和 `*.key`。过滤不能识别所有密钥，处理敏感代码前请先关闭补全。

插件最多等待浏览器授权三分钟，仅将访问令牌存入 VS Code SecretStorage，不读取本机 Cursor 配置。**Cursor Tab: Sign Out Locally** 删除本地令牌，浏览器会话仍保留。当前不自动刷新令牌。服务端拒绝访问时，插件暂停补全，请检查账号的 Tab 权限，必要时重新登录。

## 本地构建

开发需要 JDK 17、Node.js 22.12+ 和 npm。Windows 下第一条命令使用 `.\gradlew.bat`。

```sh
./gradlew :core:allTests :core:jsNodeProductionLibraryDistribution
cd vscode
npm ci
npm test
npm run package
```

Kotlin Multiplatform 核心把按行返回的修改转换为可按顺序执行的 UTF-16 编辑操作，测试覆盖 JVM 和 JS。VS Code 插件将 Kotlin/JS 产物与 TypeScript 一起打包。修改 Kotlin 后需要重新生成 JS 产物。JetBrains 适配器计划后续实现。

## 致谢

感谢以下项目分别提供协议示例、编辑器交互设计参考和浏览器登录流程参考。

- [neocursor.nvim](https://github.com/teocns/neocursor.nvim)
- [Unify Chat Provider (UCP)](https://github.com/smallmain/vscode-unify-chat-provider)
- [pi-cursor-oauth](https://github.com/kenryu42/pi-cursor-oauth)

本项目独立开发，与 Cursor 官方无隶属关系。[MIT 许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.txt)
