# Kun 0.4.12

Kun 0.4.12 新增无限画布。遇到报错，可以把终端里的几行输出直接连到 Code 会话，再用 `/swarm` 让多个 Agent 分头排查。做设计时，也可以从一块五孔安装板开始，改尺寸、看预览，导出模型交给切片软件。

## ✨ 新功能

- **无限画布**：把终端、文件、浏览器和会话放在同一张画布上，选中几行报错就能问 Kun。
  1. **并排打开窗口**：在桌面端切换到「无限画布」，打开项目目录，添加终端和一个 Code 会话。
  2. **选中报错**：在终端选中要分享的几行，点击标题栏的链条图标，选择接收会话。
  3. **核对后发送**：选择「引用一次」，检查预览并点击「确认连接」。在会话里写下问题再发送，Kun 不会因此接管终端。
- **参数化 3D 建模**：在设计画布上改板宽、调孔径，旋转模型检查细节，再导出 3MF 或 STL。
  1. **打开五孔板**：在桌面端「产物」中选好项目，进入「3D 打印 → 从五孔安装板开始」。首次使用按提示启用 Sculta。
  2. **试改板宽**：把板宽从 80 改成 96 毫米，点「重建预览」。四角的安装孔随之移动，中心孔直径不变。
  3. **导出模型**：保存新版本，点「准备打印」。检查通过后可导出模型或在 Bambu Studio 中打开，切片和打印由你决定。
- **Swarm 并行任务**：用 `/swarm` 拆分一次请求，在会话侧栏跟踪每项任务的进度和产出。
  1. **开启编排**：在「设置 → 实验功能 → 自动化」开启「Graph 编排」，在 Code 主会话选择 Kun Agent 和 Agent 模式。
  2. **试一次分工**：发送 `/swarm 分别检查前端和后端的测试覆盖，汇总遗漏的场景。` 互不依赖的任务可以并行执行，下一轮仍用原来的模式。
  3. **查看结果**：展开主会话的任务树，点节点查看依赖、工具调用和产出。任务结束后可回看最终报告。
- **KunDive Live**：在 macOS 和 Windows 上，选一个窗口就能连续提问、插话打断和添加屏幕标注。可以用系统听写搭配普通模型，也可用有 Live 权限的 OpenAI 或 Gemini 官方 API 密钥直连。常规构建只提供对话和演练，不会代你修改窗口内容。
- **网页阅读与变化监控**：在内置浏览器提取当前页正文，或从知识库菜单一次导入最多 5 个公开链接。可以对比来源、另存为 Markdown，或将资料加入聊天草稿。定时任务勾选「仅在网页变化时执行」后，首次读取会执行任务，此后正文不变就跳过模型调用。
- **小 Kun 自动跟进**：为选中的会话设定截止时间，让小 Kun 只提醒、核对结果，或按原要求跟进改稿和复验。权限审批仍需你处理，不会自动合并、推送或发布。
- **自动记忆与生效时间线**：小 Kun 和 Code 可以记住「以后先说结论」这样的长期偏好，也能在同一授权项目中共享包管理器等约定。在「设置 → 记忆」查看某天生效的规则，记录临时例外或更正旧值。
- **3D 场景与 Blender 渲染**：在 Design 里布置家具、预览产品，或导入 GLB、内嵌资源的 glTF、OBJ 和 STL。安装 Blender 4.2 或更高版本后，3D 演示画板还可在本机渲染，导出 PNG 和可编辑的 `.blend` 工程。
- **白板动画演示**：按顺序展开架构图，用自动聚焦和沿连线移动的粒子演示数据流。可导出动态 SVG、GIF，设备支持编码时还可导出 MP4。
- **对话翻译**：发送前把草稿译成中文或英文，核对原文再发送。阅读时可以选词翻译、按键悬停翻译段落，或双语显示整条回复。
- **本地 Agent 会话接续**：在实验功能中按需开启 Codex、Claude Code 或 OpenCode 来源，即可在项目侧栏只读预览近期会话。选择「在 Kun 中继续」会新建对话，保留原记录。
- **本地 Git 巡查**：在小 Kun 私聊中连接仓库，定期查看分支、提交和工作区状态变化，无需连接 GitHub。另行授权 AI 审阅后，有新改动时才把符合条件的文件路径和差异片段发给所选模型。
- **只读 Code Mode**：在普通的 Kun Agent 代码会话中，Agent 可以一次读取并比较多份项目文件，例如汇总各子项目要求的 Node.js 版本。分析脚本不能写文件或访问网络。

## 🐛 修复与改进

- **代码审阅与合入**：按路径查找文件，筛出未审阅的改动，逐个标记并跳到下一项。待合入的版本变化后会提示复核，避免沿用旧结论。
- **多 Agent 协作**：在执行时间线上查看一批任务的并行时段和交接记录。侧栏把等待审批、需要回答和待合入的会话集中到「需关注」。
- **Work 阅读与写作**：沉浸阅读支持调整字号、字体和背景，回来时可从上次的位置继续。Markdown 文稿可恢复本地历史，发布前可检查失效链接、缺失图片和合并冲突。
- **文稿保存冲突**：编辑时发现磁盘文件已被其他程序改动，Work 会暂停自动保存，让你先对比草稿和磁盘版本，再决定保留哪一份。
- **论文库**：按标题、关键词、DOI 或 arXiv 链接查找论文，收藏后可翻译摘要、对比多篇论文，也可从勾选的结果生成调研草稿。
- **Agent 接入与扩展**：首次启动或在输入框中可扫描本机 Agent，沿用已有登录。支持从官方 ACP Registry 查找 Agent，也可以导入兼容的 Orca 插件，导入后默认停用。
- **任务工作区清理**：先预览空间占用，再选择本次清理或设置自动清理规则。只处理 Kun 创建且任务结束至少 48 小时的合格工作树，跳过仍在使用、已保留、有未提交改动或无法核实的工作树。

## 兼容与隐私提示

- **Linux 安装**：Ubuntu 24.04 默认安全策略可能阻止 AppImage 启动。建议通过 `sudo apt install ./Kun-*.deb` 安装对应架构的 deb 包，保留 Chromium 沙箱。Linux ARM64 暂不包含依赖 libnut 的本机鼠标、键盘自动化能力。
- **画布连接**：「持续关联」会在发送前重新采集材料供你核对，不会在后台自动发送。连线不授予操作权限；只有受管浏览器支持「本轮操作」，点击和滚动仍需单独确认。
- **3D 工具**：交互式场景预览不需要 Blender。参数化模型需要单独确认下载并启用本地 Sculta 引擎。导出的模型不含切片或打印指令，自定义零件请自行核对孔位与壁厚。
- **语音与翻译**：KunDive 的系统听写通道会把转写文字和勾选的窗口内容发给普通模型；WebRTC 通道会将获准的麦克风音频和窗口画面发给 Live 服务商，连接时就可能计费。对话翻译会把待译文字发给你选择的 MyMemory 公共服务或模型，请勿提交敏感内容。
- **记忆与旧版本**：新桌面配置默认开启自动记忆，已明确关闭的配置保持关闭。仅查看时间线不会转换记录；首次保存时间线变更或获准写入提案时，该条记忆会转为本地 Markdown。旧版 Kun 无法正常使用已转换的记录，请勿用旧版本写入同一数据目录。

---

## English

Kun 0.4.12 introduces Infinite Canvas. Send a few lines of terminal output to a Code session, then use `/swarm` to investigate the error from several angles. In Design, try resizing a five-hole mounting plate and exporting the result to your slicer.

### Features

- **Infinite Canvas**: Put a terminal next to your chat and ask Kun about just the lines you select.
  1. **Open two windows**: On desktop, switch to Infinite Canvas, open a project folder and add a terminal and a Code session.
  2. **Select the error**: Highlight the relevant lines in the terminal, click the link icon in its title bar and choose the receiving session.
  3. **Review and send**: Choose Once, check the preview and click Attach. Add your question in the chat and send it. Attaching text does not give Kun control of the terminal.
- **Parametric 3D modeling**: Adjust dimensions and hole sizes, rotate the part to inspect it, then export 3MF or STL.
  1. **Open the sample**: Pick a project in Artifacts on desktop. Under 3D printing, choose Start with a mounting plate. Enable Sculta when prompted on first use.
  2. **Change the width**: Set the width from 80 to 96 mm and click Rebuild. The four mounting holes move with the corners while the center hole keeps its diameter.
  3. **Export the part**: Save a new version and choose Prepare to print. Once the checks pass, export the model or open it in Bambu Studio. You decide when to slice and print.
- **Parallel tasks with Swarm**: Use `/swarm` to split a request and track each task’s progress and output in the sidebar.
  1. **Enable Graph**: Turn on Graph orchestration in Settings → Labs → Automation. In your main Code chat, select Kun Agent and Agent mode.
  2. **Try a request**: Send `/swarm Check frontend and backend test coverage separately, then summarize the gaps.` Independent tasks can run in parallel without changing the default for your next turn.
  3. **Inspect results**: Expand the task tree under the main chat. Select a node to see dependencies, tool calls and outputs. Reopen the final report after the work is done.
- **KunDive Live**: On macOS and Windows, ask follow-up questions about a selected window, interrupt a reply or mark up the screen. Pair system dictation with a regular model or connect directly with a Live-enabled OpenAI or Gemini API key. Standard builds support conversation and rehearsal only, not edits to the window.
- **Web reader and change monitoring**: Extract the current page in the built-in browser or import up to five public links from the knowledge base menu. Compare sources, save Markdown or add material to a chat draft. If you enable change monitoring on a schedule, it runs once and then skips model calls whenever the text is unchanged.
- **Auto follow-up with Kun**: Set a deadline for selected sessions. Ask Kun to notify you, inspect results or follow up on revisions and verification within the original request. You still handle permission prompts. Follow-up never merges, pushes or publishes automatically.
- **Automatic memory and timelines**: Kun and Code can remember preferences such as “give me the conclusion first” and share conventions like the package manager within the same authorized project. In Settings → Memory, check which rule applied on a given date, set a temporary exception or correct an earlier value.
- **3D scenes and Blender rendering**: Arrange furniture, preview a product or import GLB, self-contained glTF, OBJ and STL models in Design. With Blender 4.2 or later installed, render 3D presentation boards locally and export a PNG or an editable `.blend` project.
- **Animated whiteboards**: Reveal an architecture diagram step by step and trace data along connections with auto focus and moving particles. Export animated SVG, GIF or, on devices with a compatible encoder, MP4.
- **Chat translation**: Translate a draft into Chinese or English and check the original before sending. Look up selected words, hold a key and hover over a paragraph, or view an entire reply in both languages.
- **Continue local Agent sessions**: Enable Codex, Claude Code or OpenCode individually in Labs to preview recent sessions in the project sidebar. Continuing in Kun creates a new chat and leaves the original history intact.
- **Local Git checks**: Connect a repository in a private Kun chat to check branch, commit and working tree changes on a schedule without GitHub. If you opt in to AI review, Kun sends eligible file paths and diff excerpts to the selected model when there are new changes.
- **Read-only Code Mode**: In a regular Kun Agent coding session, the Agent can compare several project files in one pass, for example to list the Node.js versions required by each package. The analysis script cannot write files or access the network.

### Fixes and improvements

- **Code review and merging**: Search by path, filter for unreviewed files and move to the next file as you mark each one reviewed. If the version changes before merging, Kun prompts you to review it again.
- **Multi-Agent coordination**: See when tasks ran in parallel and how they changed hands on the execution timeline. The sidebar groups chats that need an approval, an answer or a merge review.
- **Reading and writing in Work**: Adjust text size, font and background in the immersive reader and resume where you left off. Restore Markdown drafts from local history and check for broken links, missing images and merge conflicts before publishing.
- **Conflicting edits**: If another app changes a file on disk while you edit, Work pauses autosave. Compare the draft with the file on disk before choosing which one to keep.
- **Paper library**: Search by title, keyword, DOI or arXiv link. Save favorites, translate abstracts, compare papers or start a research draft from selected results.
- **Agent setup and plugins**: Scan for installed Agents during setup or in the composer and reuse your existing sign-in. Find Agents in the official ACP Registry or import compatible Orca plugins, which start disabled.
- **Task workspace cleanup**: Preview disk usage before a one-time cleanup or configure automatic rules. Only eligible Kun-created worktrees whose tasks ended at least 48 hours ago are considered. Active, pinned, modified or unverifiable worktrees are skipped.

### Compatibility and privacy notes

- **Linux installation**: Ubuntu 24.04 may block AppImage startup under its default security policy. Use `sudo apt install ./Kun-*.deb` with the matching architecture to keep the Chromium sandbox enabled. Linux ARM64 does not include libnut-based local mouse and keyboard automation.
- **Canvas links**: “Keep linked” refreshes material for review before you send. It never sends anything in the background. Linking does not grant control. Only managed browsers support “This turn”, and clicks and scrolls still require separate confirmation.
- **3D tools**: Interactive scene previews work without Blender. Parametric modeling requires your approval to download and enable the local Sculta engine. Exports contain geometry, not slicing or print instructions. Verify hole placement and wall thickness yourself for custom parts.
- **Voice and translation**: KunDive’s dictation mode sends the transcript and selected window context to your regular model. WebRTC sends authorized microphone audio and window frames to the Live provider, which may charge as soon as you connect. Chat translation sends text to the public MyMemory service or your chosen model. Avoid sensitive text.
- **Memory and older versions**: Automatic memory is on for new desktop profiles and stays off if you previously disabled it. Viewing a timeline changes nothing. The first saved timeline change or authorized proposal write converts just that record to local Markdown. Older Kun versions cannot use converted records correctly. Do not use an older version to write to the same data directory.

[Full changelog](https://github.com/KunAgent/Kun/compare/v0.4.11...v0.4.12)
