# Kun 0.4.11

0.4.11 带来全新的 KunDive 语音屏幕助手，在 macOS 与 Windows 上用语音或文字对所选窗口获取实时指引与演练；输入区支持定时发送与错峰队列，远程访问全面升级为「远控作业中心」并新增无线副屏、文件互传与传入麦克风，同时加入滴答清单 / TickTick 双向同步、Windows 融合标题栏、流式文字动效与会话内代码批注审查。

## ✨ 新功能

- **KunDive 语音屏幕助手**：在 macOS 与 Windows 上新增原生语音屏幕助手悬浮窗，内置系统实时听写、「说完发送」与「持续操控（Drive）」——支持边说边改口、语音暂停/继续与双 Esc 急停。可独立配置规划模型，按轮勾选分享所选窗口的脱敏控件摘要或单帧图像，并在常规构建中提供只读的「指引」与「演练」模式。
- **输入框定时发送与错峰执行**：输入区新增定时发送，内置 30 分钟后、1 小时后、低谷 00:35、明天 09:00 快捷预设及 30 天内自定义时间，支持休眠防唤醒与最小化到托盘后台按时发出。错过超过 15 分钟默认暂停等待确认以防错峰任务误发（可按需开启自动补发），队列内随时可修改时间或立即发送，侧栏同步提醒已错过项。
- **远控作业中心、无线副屏与文件互传**：远程访问焕新为「远控作业中心」，集中连接同账号多台电脑并支持「小窗观看」；支持用手机或平板扩展 Mac 无线副屏（及 Agent 工作屏与镜像模式），新增双向远程桌面文件互传、接管端传入麦克风，以及远控期间保持 Mac 唤醒开关。
- **滴答清单 / TickTick 双向同步**：桌面待办支持中国版滴答清单与国际版 TickTick 双向同步，提供个人 API 口令与自建应用 OAuth 2.0 两种连接方式。可按清单范围同步收集箱、一级子任务、标签、四象限优先级映射与历史已完成任务，并内置双端编辑冲突对比解决与云端删除本地保留策略。
- **Windows 融合标题栏与流式动效**：Windows 客户端换上全新融合标题栏，单栏整合应用菜单、工作区切换、当前会话与 Git 分支、运行状态胶囊、外部编辑器选择与自适应折叠布局。外观设置新增「柔焦浮现 / 柔边渐显 / 经典淡入 / 关闭」流式文字效果及实时重播预览，同步带来全新 Agent 状态玫瑰动效、悬浮极简滚动轨与 `Ctrl+Tab` 最近会话切换。
- **代码批注、并行审查与 Ultra 工作流**：变更检查器新增会话内代码 Diff 逐行及 `Shift` 多行批注（最多 100 行），支持返工请求预览与一键回填原会话输入框；多 Agent 团队面板新增「并行结果」对比审查与批量一键独立 Worktree 隔离。Ultra 推理升级多阶段意图分流，在复杂任务中自动编排并行调查、方案对比、改动验证与独立代码审查。
- **Design 批量导出与动效工艺**：设计画布新增多画板批量导出为多页 PDF 或 HTML 压缩包（ZIP），并支持动效时间轴导出 GIF。内置 3D 展示、交互画布、动效工艺与设计转视频四项技能包，沉淀统一的设计工艺词汇与症状诊断规范，扩充 Agent 执行树、审批门控与指标图表模式卡。
- **本地模型扩展、生态连接与记忆提取模型**：模型设置新增「AI 接入本地」入口与本地扩展管理，可直接发起对话生成并加载本机供应商扩展包；插件市场接入 Supabase、Tripo 3D 官方 OAuth 2.1 远程 MCP 及 `ego lite` 浏览器等精选技能。新增 DevEco Code 外部 Agent、`MiniMax Token Plan` 的 `DeepSeek-Flash` 模型、全局独立「记忆提取模型」主备配置，以及开发浏览器预览一键导入本机 Cookie。

## 🐛 修复与改进

- **Codex 降级恢复与模型连接稳定**：完善 Codex WebSocket 降级 HTTP 时的响应体探针、错误分类与重连策略，优化兼容模型客户端流式重试、用量归一化及应用启动时的自动更新检查调度。
- **ACP 静默失败捕获与多 Agent 容错**：自动识别 OpenCode、DevEco Code 等 ACP 服务写入数据库却以正常结束返回的静默失败并准确反馈，优化子会话事件映射、审批进度条与运行错误分组。
- **远控区域路由、休眠恢复与权限校验**：升级远控协议与区域路由协商机制，改进主机休眠/唤醒后的会话与锁屏恢复，强化输入仲裁与控制包健康检测。
- **窗口关闭行为、离线 OCR 与技能目录权限**：新增窗口关闭行为设置（每次询问 / 最小化到托盘 / 退出应用），内置离线英文 OCR Worker 服务于本地窗口与模拟器检查，并在安装技能前检测目标目录写权限。
- **流式 Markdown 渲染与 Fast Context 卡片**：稳定流式输出时的 Markdown 结构与代码块解码过渡，补充 Fast Context 检索卡片的只读标签、停止检索按钮、未命中状态与检索详情展示。
- **设置页布局、安全依赖与导出体验**：打磨设置导航与控件视觉层次，统一会话与画板导出菜单的分组与格式提示，优化桌面待办批量操作，并升级根仓库与运行时的 `semver` 安全依赖补丁。

## 兼容与隐私提示

- **KunDive 语音屏幕助手**：目前支持 macOS 与 Windows（Linux 与远程 Web 不提供入口）；常规构建仅开放只读的「指引」与「演练」模式，默认不开启录音或写入操控，且每轮仅在明确勾选后分享所选窗口的脱敏控件摘要或单帧图像。
- **滴答清单 / TickTick 同步**：API 口令与 OAuth 凭证仅在本机加密保存；断开关联或云端删除任务时默认保留本地 Markdown 笔记与待办，不会误删本地数据。
- **远控文件互传与传入麦克风**：远程桌面默认以仅观看模式连接，文件互传需经本机显式确认；传入麦克风须由接管端手动开启，并在被控端应用中选择对应虚拟音频输入（macOS 为 `BlackHole 2ch`，Windows 为 `CABLE Output`）。
- **记忆提取模型与 Cookie 导入**：指定自定义「记忆提取模型」后，整理记忆会将相关对话片段与已有记忆发送给所选模型或账号；开发浏览器预览的「导入 Cookie」仅在 HTTPS 页面由你手动触发时读取选定来源。

---

## English

Kun 0.4.11 introduces KunDive, a native voice screen assistant for macOS and Windows; adds scheduled sends with off-peak presets in the composer; evolves remote access into a full Remote Control Center with wireless extended displays, file transfer, and remote microphone; and brings Dida365 / TickTick two-way sync, a fused Windows title bar, streaming text effects, and inline diff review comments.

### Features

- **KunDive voice screen assistant**: A native floating voice assistant for macOS and Windows with system dictation, Speak & Send, and continuous Drive mode featuring mid-sentence corrections, voice pause/resume, and double-Esc emergency stop. Configure a dedicated planning model, explicitly opt in per turn to share redacted accessibility controls or a single-window snapshot, and use read-only Guide and Rehearse modes in regular builds.
- **Scheduled sends and off-peak queue**: Schedule composer messages with 30m, 1h, off-peak 00:35, tomorrow 09:00 presets, or any custom time up to 30 days ahead, backed by power-save protection and tray background delivery. Missed schedules over 15 minutes pause by default to prevent unintended peak-time runs (with optional auto-resend), and queued items support rescheduling, Send Now, and sidebar missed-item alerts.
- **Remote Control Center, wireless display, and file transfer**: Manage multi-computer connections and picture-in-picture mini viewing from the new Remote Control Center. Extend your Mac desktop wirelessly onto a phone or tablet (alongside Agent Display and mirroring), transfer files across remote sessions with explicit local confirmation, pass through a remote microphone, and keep your Mac awake during active sessions.
- **Dida365 / TickTick two-way sync**: Sync Desktop Daily Notes with Dida365 (China) or TickTick (Global) via Personal API Token or custom OAuth 2.0. Choose list scopes, sync inbox items, first-level subtasks, tags, quadrant-to-priority mappings, and completed history, with side-by-side conflict resolution and safe keep-local delete policies.
- **Windows fused title bar and streaming polish**: Windows receives a unified fused title bar combining app menus, workspace tabs, active thread and Git branch metadata, live status pills, external editor picker, and responsive collapsing. Appearance adds Blur-in, Soft-edge, Fade, and Off streaming text effects with replay preview, alongside the new Agent Rose indicator, minimal overlay scroll rail, and `Ctrl+Tab` recent-thread cycling.
- **Inline diff comments, parallel review, and Ultra workflow**: Annotate single or Shift-selected multi-line ranges (up to 100 lines) directly in the Change Inspector, preview revision requests, and send them back to the composer. Team panels add Parallel Results comparison and one-click all-worktree isolation, while Kun Ultra automatically orchestrates parallel exploration, alternative comparison, verification, and independent code review on complex tasks.
- **Design batch export, motion craft, and Agent UI patterns**: Export multi-board designs as multi-page PDFs or HTML ZIP archives and render motion timelines to GIF. Ships four new bundled skills (3D Showcase, Interactive Canvas, Motion Craft, Design to Video), a unified design craft vocabulary and critique guide, and new Agent execution-tree, approval-gate, and chart pattern cards.
- **Local model extensions, curated ecosystem, and memory model**: Add local provider extensions conversationally via “AI Local Provider” in Settings and manage local directories cleanly. The plugin marketplace adds OAuth 2.1 remote MCP connectors for Supabase and Tripo 3D plus curated skills including ego lite browser; also adds DevEco Code harness support, `DeepSeek-Flash` in MiniMax Token Plan, global primary/fallback Memory Extraction Model settings, and one-click Cookie import for HTTPS dev previews.

### Fixes and improvements

- **Codex HTTP recovery and model stability**: Harden Codex WebSocket-to-HTTP fallback probing and error classification, while improving OpenAI-compatible stream retries, usage normalization, and startup update scheduling.
- **ACP silent-error detection and Agent reliability**: Surface silent assistant failures stored by OpenCode and DevEco Code ACP servers, alongside cleaner child-session event mapping, approval progress, and error grouping.
- **Remote regional routing, sleep recovery, and permissions**: Upgrade remote protocol and regional relay negotiation, refine sleep/wake and lock-screen recovery, and tighten input arbitration and permission checks.
- **Window close behavior, bundled OCR, and skill access**: Add configurable window close actions (Ask, Minimize to tray, Quit), bundle an offline English OCR worker for local window and simulator inspection, and pre-check skill directory write permissions.
- **Streaming Markdown stability and Fast Context cards**: Stabilize streaming Markdown layout and code-block decoding, and refine Fast Context cards with read-only badges, stop controls, no-match states, and step details.
- **Settings layout, security deps, and unified export menus**: Polish Settings navigation and controls, unify conversation and canvas export menus, refine Daily Notes batch actions, and patch `semver` production dependencies.

### Compatibility and privacy notes

- **KunDive voice screen assistant**: Available on macOS and Windows (hidden on Linux and remote web). Regular builds expose read-only Guide and Rehearse modes only, never record automatically, and share only the redacted control summary or single-window snapshot you explicitly select each turn.
- **Dida365 / TickTick sync**: API tokens and OAuth credentials are stored encrypted on this device; disconnecting or deleting a task remotely preserves your local Markdown notes by default.
- **Remote file transfer and microphone**: Remote desktop sessions start in view-only mode and require local confirmation for file transfers. Remote microphone input must be enabled manually by the controller, and the host app must select the matching virtual audio input (`BlackHole 2ch` on macOS, `CABLE Output` on Windows).
- **Memory extraction model and Cookie import**: Choosing a custom Memory Extraction Model sends relevant conversation excerpts and existing memories to that model or account; dev-preview Cookie import runs only on HTTPS sites when explicitly triggered.

[Full changelog](https://github.com/KunAgent/Kun/compare/v0.4.10...v0.4.11)
