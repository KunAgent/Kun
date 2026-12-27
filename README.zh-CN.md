<p align="center">
  <img src="src/asset/img/kun.png" width="72" alt="Kun 蓝色 K 标识">
</p>

<h1 align="center">Kun</h1>

<p align="center">
  本地优先的 AI 工作台：和多个 Agent 一起写代码、做设计、处理文档、运行 Notebook。
</p>

<p align="center">
  <a href="https://github.com/KunAgent/Kun/releases">下载</a>
  &nbsp;·&nbsp;
  <a href="https://www.kun-agent.com/docs">文档</a>
  &nbsp;·&nbsp;
  <a href="./release/release-v0.4.12.md">更新日志 (0.4.12)</a>
  &nbsp;·&nbsp;
  <a href="./SECURITY.zh-CN.md">安全策略</a>
  &nbsp;·&nbsp;
  <a href="./README.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/KunAgent/Kun/releases"><img src="https://img.shields.io/github/v/release/KunAgent/Kun?label=release" alt="Kun 最新 GitHub Release"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey" alt="支持 macOS、Windows 和 Linux">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20NC%201.0-blue" alt="Kun 使用 PolyForm Noncommercial 1.0.0 许可证"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/readme/hero-dark.webp">
    <img src="./docs/assets/readme/hero-light.webp" width="100%" alt="Kun：本地优先的 AI 工作台。桌面 Code 界面、终端 TUI 与吉祥物">
  </picture>
</p>

## 0.4.12 新功能上手

| 桌面端新功能 | 试一试 |
| --- | --- |
| [<img src="./release/previews/v0.4.12/1.webp" width="168" alt="无限画布：把终端选区连到会话">](docs/architecture/infinite-canvas-agent-links.zh-CN.md) | **[无限画布](docs/architecture/infinite-canvas-agent-links.zh-CN.md) · 只分享报错的几行**<br>在同一张画布上打开终端和 Code 会话。选中报错，点击终端标题栏的链条图标，选择接收会话和「引用一次」。核对预览后确认连接，再发送问题。连线不会授予终端控制权。 |
| [<img src="./release/previews/v0.4.12/2.webp" width="168" alt="参数化 3D 建模：调整五孔安装板的尺寸">](docs/SCULTA_3D.md) | **[参数化 3D 建模](docs/SCULTA_3D.md) · 改一块五孔安装板**<br>在「产物」里选好项目，打开「3D 打印 → 从五孔安装板开始」。首次使用按提示启用 Sculta。把 `width` 从 80 改为 96 毫米，点「重建预览」观察四角孔位的变化。保存新版本后可导出 3MF 或 STL。 |
| [<img src="./release/previews/v0.4.12/3.webp" width="168" alt="Swarm：多项任务并行执行后汇总成一份报告">](docs/graph-mode.md) | **[Swarm 并行任务](docs/graph-mode.md) · 分头检查测试覆盖**<br>在「设置 → 实验功能 → 自动化」开启「Graph 编排」。在 Code 主会话选择 Kun Agent 和 Agent 模式，发送：`/swarm 分别检查前端和后端的测试覆盖，汇总遗漏的场景。` 在侧栏展开任务树查看进度和结果。 |

[查看 0.4.12 完整更新日志与兼容性提示 →](release/release-v0.4.12.md)

## 为什么是 Kun

你可以在 Work 整理资料，把它作为只读知识库挂到 Code 会话，再在 Design 画布上确认原型，交给 Agent 实现。桌面端和终端共用本机的 HTTP/SSE 运行时（`kun serve`），切换界面时可以接着同一个会话工作，复用模型配置并查看待审批事项。

<table>
  <tr>
    <td><a href="docs/DESIGN_MODE.md"><img src="./docs/assets/readme/feature-code.png" width="420" alt="Code：项目、终端、Git 与 Diff 在一处，Design 画布把原型带进代码"></a></td>
    <td><a href="docs/paper-evidence-workspace.md"><img src="./docs/assets/readme/feature-work.png" width="420" alt="Work：文档、论文和资料放在同一个工作区"></a></td>
  </tr>
  <tr>
    <td><a href="docs/code-agent-chats-and-rooms.md"><img src="./docs/assets/readme/feature-agents.png" width="420" alt="Agent 对话：和个人 Agent、Codex、Claude Code、OpenCode 私聊或拉群"></a></td>
    <td><a href="docs/provider-configuration-and-gateway.md"><img src="./docs/assets/readme/feature-models.png" width="420" alt="模型与网关：接入任意兼容 Provider，本地网关复用同一份配置"></a></td>
  </tr>
</table>

## 核心工作区

- **Code**：在单目录或多目录项目中使用终端、Git Worktree 和变更检查器。按路径筛选未审阅文件，在 Diff 中批注并逐个标记。用可停靠的浏览器预览页面，也可在右侧面板连接本机 iOS / Android 模拟器或 USB 设备（iOS 模拟器需要 macOS）。HTTPS 侧边浏览器与开发预览可在你手动触发时导入本机登录态。
- **Design 与 3D**：在 [Design 画布](docs/DESIGN_MODE.md)上预览多屏原型，导出 PDF、HTML 压缩包或 GIF。可直接搭建 3D 场景或导入 GLB、内嵌资源的 glTF、OBJ 和 STL。交互预览不需要 Blender；安装 [Blender 4.2+](docs/BLENDER_3D.md) 后，还能在本机渲染 3D 演示画板，导出 PNG 或可编辑的 `.blend` 工程。
- **Work、论文与 LaTeX**：用标签页和分屏组织会话、Markdown、代码与 Office 文件（`.docx`、`.xlsx`、`.pptx`）。选中文字即可改写、扩写或引用，也可编辑或分析表格。Markdown 文稿可恢复本地历史，遇到外部修改时先对比再保存。在**论文库**按标题、DOI 或 arXiv 链接查找和对比论文。每篇 PDF 都有专属助手，支持引文回跳，摘录先进入草稿再发送。支持新建或导入 **LaTeX 论文项目**，可使用本地 `latexmk` 或按需下载的 TinyTeX，并提供 SyncTeX 双向定位、`\cite` 补全，以及先审阅再编译的改写。
- **Notebook 与 Colab 训练**：在独立 **Notebook** 空间新建、导入或恢复 `.ipynb`，连接 Google Colab GPU/TPU 运行时或本地 / 远端 Jupyter 服务器。可运行单元格、查看内核变量、转发端口、按文件夹上传，并把 Google Drive 挂到 `/content/drive` 做持久化，同时配合 Notebook 助手排查报错。Code 中还可监控多账号 Colab 训练任务的日志、指标、GPU / 显存趋势，并提供启动前审批、空闲自动停机和低 CU 提醒。
- **Agent 对话与协作编排**：在 Code 中与个人 Agent 及外部编程 Agent 私聊或拉群。可从模型选择器切换已就绪的 Agent，把推理档位调到 **Ultra**，并查看房间审批或单轮运行过程。输入区支持定时发送，内置快捷预设和低谷 00:35；队列可在托盘后台按时发出，错过超过 15 分钟默认暂停。开启**托管模式**后，任务会分派到隔离工作区，并在**话题简报**汇总进展——改动仅在检查和验收通过后合入本地，不会自动推送。**Graph Mode** 支持用 `/swarm` 只为当前请求安排并行任务。也可以让小 Kun 在指定时间内跟进选中的会话，提醒你或核对结果；需要授权时仍由你审批。
- **模型、订阅与本地网关**：支持自带 API Key、登录已有订阅或连接本地模型——覆盖 DeepSeek（含原生联网搜索 / 网页抓取与 ASR / TTS）、OpenAI、Anthropic、Gemini、Kimi、GLM、Qwen、MiniMax、xAI、OpenRouter、Amazon Bedrock、Azure OpenAI、Ollama、LM Studio 等几十个预设。输入框可查看实时订阅配额和按 Agent 统计。其他客户端可通过内置本地模型网关复用同一份 Provider 配置。

<details>
<summary>支持的外部 Agent 与共享运行时能力</summary>

Kun 通过统一的 `DelegatedTurnRuntime` 把原生循环与外部引擎接入同一工作台：

- **内置一等引擎**：Kun、Claude Code、Codex、Cursor、Antigravity（ACP）、OpenCode、Devin、Pi。
- **更多 ACP 与终端 CLI**：内置探测 GitHub Copilot CLI、Cline CLI、Kimi Code、MiniMax Code、Goose、Factory Droid、Grok Build、Qoder CLI、MiMo Code、Hermes Agent、DevEco Code 及多款终端 CLI，也支持添加自定义 ACP 或终端 Agent。
- **共享 `kun-tools` MCP 桥接**：兼容的外部 Agent 可按单回合授权调用 Kun 托管能力——包括带预算的快速仓库检索（`fast_context`）、可编辑 Excalidraw 白板、UI 设计画板、内联交互组件、MCP 服务、Skills、记忆与任务分派，始终受当前回合的审批与沙箱策略约束。

</details>

## 更多内置能力

| 模块 | 主要功能 |
| --- | --- |
| **[Kun Reader](docs/KUN_READER.md)** | 在内置浏览器提取当前页正文，或从「知识库 → 导入网页」一次读取最多 5 个公开链接。可对比来源、保存为 Markdown 或加入聊天草稿。每天或按间隔运行的定时任务可勾选「仅在网页变化时执行」，首次成功运行后，正文不变就跳过模型调用。 |
| **白板、交互组件与产物** | 在产物库复查和更新报告、图表与图示。和 Agent 在 Excalidraw 白板上绘图，分步演示数据流，导出 `.excalidraw`、动态 SVG、GIF 或 MP4（需设备支持编码）。在对话中预览交互式 HTML 组件，或安装为保留本地状态的桌面小应用，确认后可带着当前状态回到原会话追问。 |
| **待办** | 支持独立小窗（macOS `Cmd+Shift+D`，其他平台 `Ctrl+Shift+D`）或停靠在主窗口分栏。按天保存为本地纯 Markdown，支持清单、分组、标签、附件，提供今天 / 未来 7 天 / 收集箱筛选与列表 / 四象限 / 日历视图、未完成待办顺延、可选的带冲突选择云同步，以及直接交给 Agent 或关联会话同步进度。可选接入**滴答清单 / TickTick** 双向同步；凭证留在本机，断开关联或云端删除时默认保留本地笔记。 |
| **手机与远程桌面** | **远控作业中心**统一管理手机、浏览器入口与电脑间远控（覆盖 macOS、Windows x64、Linux）。手机支持**免登录**通过局域网、Tailscale 或自建隧道建立加密直连，使用 5 分钟有效的一次性配对码。会话默认仅查看；可按设备授予控制，Mac 主机支持可选的一次性加密挑战手动锁屏解锁，也可用手机或平板扩展 Mac 无线副屏。文件互传需本机确认，传入麦克风需手动开启，远控期间可保持 Mac 唤醒，还可将项目 HTML 文件发送到已配对手机离线阅读。 |
| **连接、IM 与自动化** | 可选接入 **GitHub App** 与 **Gmail**，也支持通过官方二维码流程将私人个人 Agent 绑定到**飞书 / Lark** 或**微信**（无需公网回调服务器）。通过项目级或用户级 **MCP 与 Skills**（附带内置技能包）、可视化 **Workflow 与 Loops**、可搜索且支持批量管理的**定时任务**、运行时 **Hooks** 与 **Extension 扩展平台**（支持声明轻量只读原生手机视图）按需扩展。 |
| **语音与桌面伙伴** | 支持本地 Whisper 或供应商语音转文字，以及按需下载的本地 `sanoTTS` 朗读与供应商 TTS。在 macOS 与 [Windows](docs/kundive-windows.md) 上，用 [KunDive Live](docs/kundive-live.md) 围绕所选窗口连续提问、打断回答或添加标注。可用系统听写搭配普通模型，或授权 Live 服务商接收麦克风音频和窗口画面。常规构建仅提供对话、指引与演练，不会修改窗口内容。可在**设置 → 宠物**中按需唤醒**桌面伙伴**（小坤、iKun、鲸鱼娘及实时程序化黑猫 Kuro）。桌面伙伴默认隐藏，仅感知粗粒度活动状态，不读取输入文字或音频。 |

## 看一眼

<table>
  <tr>
    <td align="center"><img src="./docs/assets/readme/code-mode-overview.webp" alt="Code 界面：项目、任务入口与输入区"><br><b>Code</b> · 项目、任务、Diff 与 Agent 对话</td>
    <td align="center"><img src="./docs/assets/readme/work-mode-overview.webp" alt="Work 界面：文件树、文档与 Work 助手"><br><b>Work</b> · 文档、论文、LaTeX 与表格</td>
  </tr>
</table>

## 本地优先，权限在你

- **数据留在本机。** 线程、回合、审批、用量与待办均存在本地（只追加 JSONL 日志与本地 Markdown），每个数据目录由单个 Service Manager 持有写所有权。使用云端模型时，只有当前请求所需上下文会发往你选择的 Provider。
- **动手前先确认。** 工具调用、目录范围、远控授权与小应用启动器创建默认都需要明确批准。远控会话默认仅查看。KunDive 不会自动开始录音。长期记忆、群聊以及 IM 中的文本回复都不会扩大权限。
- **翻译由你选择。** 发送前可翻译草稿，阅读时可选词翻译或双语查看回复。待译文字会发给你选择的 MyMemory 公共服务或模型，请勿提交敏感信息。
- **长期记忆可查可管。** 新桌面配置默认启用[自动记忆](docs/routine-memory.zh-CN.md)，此前已关闭的保持关闭。小 Kun 和 Code 可在同一授权项目中共享「这个项目用 pnpm」等约定。在「设置 → 记忆」查看[生效时间线](docs/memory-timeline.zh-CN.md)、设定临时例外或更正旧值。也可以在个人 Agent 私聊信息面板编辑或删除记忆；「整理记忆」只生成待审核的合并建议。
- **GUI 与 TUI 共用缓存优先运行时。** 不可变提示词前缀、有界缓存与摘要 / 窗口化压缩把 Token 花在真正的工作上；桌面端与内联终端 TUI 连接同一个 `kun serve` 运行时，线程、计划与审批两边无缝衔接。

## 三步开始

1. **下载安装。** 从 [GitHub Releases](https://github.com/KunAgent/Kun/releases) 选择对应平台的安装包。
2. **连接模型或 Agent。** 填写 API Key、登录已有订阅、连接 Ollama 等本地模型，或直接选用本机已安装的外部编程 Agent。详见 [Provider 文档](docs/model-provider-presets.md)。
3. **交给它一件具体的事。** 在 **Code** 打开一个或多个项目目录，把文档或论文拖进 **Work**，或打开 **Notebook** 连接 Colab / Jupyter。

| 平台 | 安装包 | 架构 |
| --- | --- | --- |
| macOS | `.dmg` / `.zip` | Apple Silicon (`arm64`) / Intel (`x64`) |
| Windows | `.exe` | `x64` |
| Linux | `.AppImage` / `.deb` | `x64` / `arm64` |

在 Debian / Ubuntu 上请使用 `sudo apt install ./Kun-*.deb` 安装 `.deb`，让 apt 自动补齐 `libnotify4` 等依赖（`dpkg -i` 不会处理依赖，在精简系统上会失败）。

## 从源码运行

需要 **Node.js 22.19+**。`npm run dev` 不需要 Rust 或 Cargo。

**生产构建和安装包：** 在 macOS 和 Linux 上，`npm run build`（`npm run dist:mac`、`npm run dist:linux` 和 `npm run dist:linux:arm64` 也会调用它）需要带 Cargo 的稳定版 Rust 工具链。[`scripts/build-service-manager-helper.cjs`](scripts/build-service-manager-helper.cjs) 会构建随包发布的 `kun-service-manager`。可用 rustup 安装 Rust，或将 `CARGO` 指向 Cargo 可执行文件。用 `rustup target add` 安装对应 target：macOS 通用 helper 需要 `aarch64-apple-darwin` 和 `x86_64-apple-darwin`（`xcrun lipo` 还需要 Xcode 命令行工具）；Linux x64 和 arm64 分别使用 `x86_64-unknown-linux-gnu` 和 `aarch64-unknown-linux-gnu`。Windows 不构建此 helper。安装后的应用运行时不需要 Rust 或 Cargo。

```bash
git clone --branch develop https://github.com/KunAgent/Kun.git
cd Kun && npm ci && npm run dev
```

<details>
<summary>常用命令</summary>

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 构建 workspace 包、运行时与画布应用，并启动 Electron 开发环境 |
| `npm run dev:tui` | 构建运行时并启动内联终端 TUI |
| `npm run typecheck` | 对扩展包、运行时、渲染进程与主进程执行 TypeScript 类型检查 |
| `npm run lint` | 运行文件行数检查、主进程首屏依赖检查与 ESLint |
| `npm run test` | 运行完整测试（扩展、运行时、打包、发布工作流、GUI） |
| `npm run test:fast` | 运行增量智能测试，适合本地快速验证 |
| `npm run test:gui -- <测试文件路径>` | 使用 Vitest 运行指定的 GUI 测试文件 |
| `npm run test:kun -- <测试文件路径>` | 运行指定的 Kun 运行时测试（路径相对于 `kun/`） |
| `npm run build` | 生产构建 |
| `npm run dist:mac` / `dist:win` / `dist:linux` / `dist:linux:arm64` | 构建对应平台安装包 |

中国大陆网络较慢时可在 `npm ci` 时加上 `--registry=https://registry.npmmirror.com`。

</details>

<details>
<summary>终端 TUI 与独立 CLI</summary>

保持桌面应用运行时，在任意项目目录执行以下命令即可连接它的运行时，与 GUI 共用线程、计划与审批：

```bash
kun --no-start
```

若要单独使用，请先退出桌面应用再运行 `kun`（等价别名 `kun tui`），TUI 会自行拉起运行时并在退出时关闭。详见 [Kun TUI 文档](docs/kun-tui.md)。

此外也提供不依赖 Electron 的纯 Node CLI / TUI 分发包（`@kunagent/agent`，目前处于预发布 / 候选阶段，要求 Node.js 26.4+），包含核心运行时、工具、MCP 与 Skills，不包含白板画布、远程桌面、内置桌面扩展以及本地 Office / 媒体工具链。详见 [独立 npm 分发文档](docs/kun-standalone-npm.md)。

</details>

<details>
<summary>仓库目录概览</summary>

```text
src/         Electron 主进程、preload 桥接、共享类型与 React 渲染层
kun/         本地 HTTP/SSE Agent 运行时、缓存优先循环、外部 Harness、CLI 与 OpenTUI 终端界面
packages/    Workspace SDK（@kun/provider-catalog、@kun/extension-api、@kun/extension-react、
             @kun/extension-test、create-kun-extension）
native/      平台原生辅助组件（活动感知、进程守护、远程桌面、Service Manager）
resources/   内置扩展、Skills、桌面伙伴与按需托管工具链资源
docs/        使用指南、架构文档与 Extension API v1 参考
release/     随应用更新弹窗打包的各版本发布说明
```

</details>

## 文档

| | |
| --- | --- |
| **上手** | [模型 Provider](docs/model-provider-presets.md) · [个人 Agent](docs/independent-agents.md) · [终端 TUI](docs/kun-tui.md) · [独立 npm CLI](docs/kun-standalone-npm.md) |
| **工作区** | [Code 中的 Agent 对话](docs/code-agent-chats-and-rooms.md) · [Design 画布](docs/DESIGN_MODE.md) · [论文与证据](docs/paper-evidence-workspace.md) · [LaTeX 项目](docs/latex-workspace.md) · [知识库](docs/knowledge-bases.md) |
| **协作与设备** | [Graph Mode](docs/graph-mode.md) · [记忆基础模块](docs/memory-foundation.md) · [远程桌面](docs/builtin-remote-desktop.md) · [IM 连接](docs/personal-agent-im.md) · [桌面伙伴](docs/pet-interactions.md) |
| **扩展** | [MCP 与 Skills](docs/project-mcp-skills.md) · [Loops 与工作流](docs/workflow-loop.md) · [运行时 Hooks](docs/kun-hooks.md) · [Extension 平台](docs/extensions/README.md) · [本地网关](docs/provider-configuration-and-gateway.md) |
| **开发** | [本地开发](docs/DEVELOPMENT.zh-CN.md) · [运行时架构](docs/kun-architecture.md) · [缓存优化](docs/kun-cache-optimization.md) · [Kun 运行时 README](kun/README.zh-CN.md) · [贡献指南](docs/CONTRIBUTING.zh-CN.md) |

## 参与贡献

欢迎提交 bug 修复，以及围绕 UI、运行时、Provider、文档与本地化的聚焦改进。PR 请以 `develop` 为目标分支，提交前请先阅读 [贡献指南](docs/CONTRIBUTING.zh-CN.md)；外部贡献需要签署 [CLA](./CLA.md)。安全漏洞请按 [SECURITY.zh-CN.md](./SECURITY.zh-CN.md) 中的方式报告。

<a href="https://github.com/KunAgent/Kun/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=KunAgent/Kun" alt="Kun 贡献者">
</a>

## 许可证

[PolyForm Noncommercial 1.0.0](./LICENSE) —— 仅限学习、研究和非商业用途。商业使用、托管服务或集成进商业产品，需要作者单独书面授权。

记忆架构参考了 [Nowledge Mem](https://mem.nowledge.co/zh/docs) 公开文档中的 Thread / Memory 分离与来源追踪理念，实现保持独立。

<p align="center">
  <img src="src/asset/img/kun_cheer.png" width="88" alt=""><br>
  <sub>觉得有用？点个 Star，让更多人看到 Kun。</sub>
</p>
