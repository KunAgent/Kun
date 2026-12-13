# Kun 0.4.10

0.4.10 全面升级小 Kun 私聊体验，支持审核记忆、从 Code 会话学习、按需开启日常巡视与连接 X；输入区换上全新的模型来源与实时配额选择器并加入 Ultra 推理，Code 工作台右侧也新增了本地 iOS / Android 模拟器与移动设备调试面板。

## ✨ 新功能

- **小 Kun 记忆、Code 学习与日常巡视**：在私聊中审核、修改或忽略小 Kun 的记忆建议，按需开启只读的早间简报、后台任务巡视或晚间复盘，并用 `SOUL.md` 与 `MEMORY.md` 导入导出人设与已确认记忆。新增「从 Code 学习」按项目提取脱敏候选，支持撤销导入来源与遗忘影响预览；授权本地 Grok CLI 1.x 后还可查询公开 X 内容。
- **输入区模型来源、配额与 Ultra 推理**：全新来源选择器按订阅与 API 分组切换模型，直观显示实时额度、重置时间与切换详情，支持单行刷新和切换后一键撤销。新增 Cursor 订阅配额探测、`MiniMax-M4` 模型目录及 Ultra 最高推理档位，并可在设置中按需开启「下一句建议」。
- **本地移动设备与模拟器调试**：Code 工作台右侧新增「模拟器」面板，可直接启动并连接本机 iOS 模拟器、Android 虚拟设备或 USB 调试设备，支持点按、滑动、按键、受限文本输入与手动截图入草稿，并内置基线对比、控件树/OCR 检查与控件断言。
- **工具调用轨迹、本轮产物与任务看板**：工具调用以紧凑轨线呈现并行分支与状态，本轮生成的设计稿、文档、幻灯片、报告和图片集中收拢到可折叠的「本轮产物」卡。会话看板将待回复与待审批事项归入「需要我处理」并支持搜索直达，Fast Context 检索卡片分离展示结论、文件证据与待确认问题。
- **Work 侧栏待办、笔记与桌面待办升级**：Work 右侧工具栏新增「待办」与「笔记」面板，并整合当前空间的论文库与产物筛选，Work 首页也焕新为更紧凑的继续工作入口。桌面待办新增 `⌘N` / `Ctrl+N` 快捷录入、专注视图、原稿 Markdown 视图编辑与日历四象限优化。
- **Design 图标库与 HTML 设计模式**：Design 画布内置图标库，可在 Kubai、Lucide、Heroicons 和 Radix Icons 中搜索图标、调整尺寸与样式后复制 SVG 或直接应用到选中元素。HTML 设计配置新增默认关闭的「设计模式（自动 / 指定）」，支持按模式生成并检查覆盖状态。
- **Mac 锁屏恢复与账号远控管理**：已授权的 Mac 处于唤醒但锁屏状态时，可从远控恢复卡打开独立窗口输入登录密码解锁，解锁后先以仅查看重连。远程访问新增「账号远控电脑」管理面板查看已登记设备与配额，并新增音频中继支持。
- **用量明细、配额总览与计划执行配置**：用量面板区分展示供应商报告费用、缓存账号额度与 API 等价估算，新增按项目统计并在配额页支持卡片与紧凑列表切换。计划卡支持独立配置执行者、模型与 Worktree 环境，不改动输入框当前选择。

## 🐛 修复与改进

- **桌面性能与资源占用**：按需延迟加载桌面 IPC、池化 PDF Worker、空闲超时断开 stdio MCP 客户端，并支持由服务管理器托管运行时与子进程守护。
- **断连恢复与 Worktree 回收**：安全恢复输出前的网络断连与模型过载并保留原模式，托管任务验收关闭后自动回收已验证的 Worktree 并保留只读审查历史。
- **Windows 安装与升级**：升级时遇到文件暂时被占用会自动重试，无法安全完成恢复时保留恢复文件和诊断日志。
- **Windows 上的 Antigravity 与远程稳定性**：改善 Windows 下 Antigravity CLI 启动、代理处理与配额读取，减少时钟偏差导致的远程意外断开并支持 ChatGPT 订阅可选 WebSocket 续传。
- **长会话阅读、浏览器预览与工作台图标**：向上加载历史消息时保持阅读位置不跳动、长用户消息支持折叠，改进 Agent 浏览器浮窗指针交互，并统一侧栏与输入区图标样式。
- **手机私聊诊断与旧版 Claw 授权**：微信与飞书私聊连接卡新增最近收发时间、异常与未确认回复提示及按连接进度开关，旧版 Claw 渠道补充独立的桌面会话显式授权与撤销。

## 兼容与隐私提示

- **Mac 锁屏恢复**：需要控制端与被控 Mac 均更新至 Kun 0.4.10 及以上版本；解锁后 Mac 本机也会显示桌面，Kun 不会保存你的登录密码。
- **可选功能默认值**：「下一句建议」与「HTML 设计模式」默认关闭，可在对应设置或设计配置中按需开启。
- **数据边界**：「从 Code 学习」提取前会对敏感信息脱敏，所有候选项须经你批准才写入记忆；本地模拟器不会自动向模型发送画面，仅在你手动加入草稿并发送后提交。

---

## English

Kun 0.4.10 upgrades direct chats with Kun—bringing memory review, learning from Code sessions, opt-in routines, and X search—while introducing a live-quota model source picker with Ultra reasoning in the composer and a local iOS/Android simulator panel in Code.

### Features

- **Kun memories, Code learning, and routines**: Review memories in a direct chat with Kun, enable read-only routines, and learn from completed Code sessions. Import or export profiles and confirmed memories via `SOUL.md` and `MEMORY.md`, revoke Code sources or preview forget/erase impact, and authorize local Grok CLI 1.x to search public X posts and threads.
- **Composer model sources, quotas, and Ultra reasoning**: Switch models by subscription or API in the redesigned source picker with live quotas, reset times, per-source refresh, and one-click undo. Adds Cursor subscription quota probing, `MiniMax-M4` in the MiniMax catalog, an Ultra maximum-reasoning level, and opt-in next-message suggestions in Settings.
- **Local mobile simulators and device debugging**: Connect local iOS Simulators, Android AVDs, or USB devices in Code’s right panel to interact and attach screenshots to your draft. Includes baseline visual diffs, view-tree and OCR inspection, and element assertions.
- **Tool trajectory, turn artifacts, and task board**: Compact trajectory rails show parallel tool branches and states, and turn outputs gather into a collapsible Turn Artifacts card. The conversation board groups pending items under “Needs my attention” with search and jump links, and Fast Context cards separate conclusions, file evidence, and open questions.
- **Work side-rail to-dos, notes, and Daily Notes**: Work’s right rail adds To-dos and Notes panels alongside workspace paper and artifact filters, paired with a cleaner Work home layout. Desktop Daily Notes adds `⌘N` / `Ctrl+N` quick task entry, focus view, original Markdown view editing, and calendar/quadrant refinements.
- **Design icon library and HTML design patterns**: Search Kubai, Lucide, Heroicons, and Radix Icons inside the Design canvas, customize size and style, then copy SVG or apply to selection. HTML design settings add opt-in Design Patterns (Auto or Manual, off by default) with coverage inspection.
- **Mac lock-screen recovery and remote computers**: Unlock an authorized, awake Mac via a separate password dialog from the recovery card and reconnect in view-only mode. Remote access adds an Account Remote Computers panel to manage registered devices and quotas, plus audio relay support.
- **Usage breakdown, quota overview, and plan execution**: Usage panels separate reported costs, cached quotas, and API estimates by project, while quota views toggle cards and compact lists. Plan cards configure their own executor, model, and Worktree environment without altering the composer.

### Fixes and improvements

- **Desktop performance and resource usage**: Lazy-load desktop IPC, pool PDF workers, idle-close stdio MCP clients, and guard hosted runtimes.
- **Disconnect recovery and worktree cleanup**: Recover safe pre-output disconnects, reclaim verified worktrees, and confirm stop/takeover actions.
- **Windows installation and upgrades**: Retry when files are in use during upgrades, and keep recovery files and logs if recovery fails.
- **Antigravity on Windows and remote stability**: Harden Windows Antigravity CLI and quotas, and reduce relay clock-skew disconnects. Also adds opt-in WebSocket continuation for ChatGPT subscriptions.
- **Long conversations, browser preview, and workbench icons**: Keep scroll position steady on older messages, fold long prompts, and unify workbench icons. Also improves Agent browser preview pointer interactions and recovery.
- **Private IM diagnostics and legacy Claw access**: Add health diagnostics to WeChat/Feishu cards and explicit thread access for legacy Claw channels.

### Compatibility and privacy notes

- **Mac lock-screen recovery**: Both the controller and the Mac host must run Kun 0.4.10 or later. Unlocking also makes the desktop visible on the Mac itself, and Kun never saves your password.
- **Opt-in features**: Next-message suggestions and HTML Design Patterns are off by default and can be enabled in Settings or Design configuration.
- **Data boundaries**: Learning from Code redacts sensitive data before extraction and queues all candidates for approval before saving; the local simulator never sends screen frames to a model automatically—screenshots are only sent if you attach them to a draft and submit.

[Full changelog](https://github.com/KunAgent/Kun/compare/v0.4.9...v0.4.10)
