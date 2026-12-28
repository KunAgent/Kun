# Kun 设计工程指南：异步操作与工作连续性

**首个试点已落地：桌面端已完成回答的操作栏。** 第 3 节记录实现和 Electron 实测，第 4 节列出后续建议，第 5 节给出复测命令。适用于 Kun 自身的界面；[设计工艺词汇](../DESIGN_CRAFT_VOCABULARY.md)供 Design 模式生成和审查作品，[产品原则](../../DESIGN.md#2-design-principles)说明为什么这样取舍。

用户点完「朗读」，把鼠标挪向「导出回答」。这时即使语音开始下载、段数变化或录音刚保存，鼠标下也应该还是「导出回答」。同时，用户应当一眼看出怎么停，出错后还能回到这条回答重试。

## 1. 先判断下一次点击会做什么

| 下一次点击的含义 | 推荐处理 | 不要做 |
| --- | --- | --- |
| 重复提交，例如保存、分叉 | 立即反馈并阻止重复执行。保留动作名，同尺寸图标位换忙碌标记；纯文字按钮让原文继续占位。 | 仅改变颜色，或等请求返回才锁定操作。 |
| 中止正在进行的任务，例如朗读 | 同一按钮改为「停止」，始终可用；把准备、下载、生成等阶段放在状态区。 | 看到 `busy` 就禁用，或只显示「正在准备…」让用户猜能否停止。 |
| 重做上一次动作，例如复制 | 原位显示短结果，成功后回到原文；失败可再次点击。 | 只剩一个无名称的对勾，或每次成功都弹全局通知。 |
| 查看新增成果，例如下载录音 | 在已有且可发现的入口下提供；只在真实文件就绪后开放。 | 在指针或焦点旁插入新按钮，或承诺下载一个尚不存在的文件。 |
| 修改内容范围，例如展开译文、打开详情 | 用户主动请求的正文可增高，保留阅读锚点；被动状态变化不应改变相邻操作的命中区域。 | 为追求零位移而裁掉错误、译文或停止入口。 |

**冲突时的顺序：** 工作和权限安全 → 看得懂、能停止、能恢复 → 位置稳定 → 紧凑与动效。这里的稳定是同一容器、语言、字号和功能集合下的状态切换，不是让所有语言、所有窗口的按钮等宽。

## 2. 为什么先改整排，而不只改转圈图标

[原帖](https://x.com/lokidotdev/status/2136076927094149587)指出图标替掉文字会使按钮变窄。Kun 还有反方向的问题：[回答操作栏](../../src/renderer/src/components/chat/message-timeline-bubbles.tsx)右对齐，外层时间信息和内层操作组都允许换行。末端「复制消息」变短会带动前面的操作，居中的「朗读」变长还可能挤出整行。只锁图标、只检查按钮自己、或给宽度加动画都不够。

**试点前的估宽样例，单位为 CSS px，不是 Electron 实测。** 以下保留当时的文案与测算结果，用于解释为什么选择临界宽度；部分翻译在试点中已更新。 取同一组可见操作：撤销文件改动、分叉回答、朗读、导出回答、复制消息。各列只变一个条件，不含时间信息、双语入口和分段计数。

| 语言 | 平时 | 下载语音时 | 复制成功时 | 新增下载音频所需额外宽度 | 按提案预留后，前三态均约为 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 中文 | 404 | 485 | 393 | +82 | 404 |
| 英文 | 524 | 634 | 484 | +120 | 524 |
| 俄文 | 700 | 812 | 644 | +115 | 719 |

例如可用宽度为 440 px 时，中文可能从一行变两行；俄文即使一开始就要换行，也应让按钮在操作期间留在原来的那一行。俄文「停止」比「朗读」长，失败文案也比默认复制文案长，不能只按空闲态锁宽。

<details>
<summary>估算口径与复核方式</summary>

从 [语言资源](../../src/renderer/src/locales/README.md)各语言 `common/` 下的 `turn-undo`、`commands-sdd`、`speak`、`phone-composer`、`sdd-frameworks` 读取 JSON。用 `@napi-rs/canvas` 的 `measureText`，常规字重、11.5px，中文用 Hiragino Sans GB，英俄用 Helvetica Neue，按缩放 1、根字号 16px 估算。五项文字宽之和加 `5 × (14 图标 + 4 内间距 + 12 两侧留白) + 4 × 6 项间距`。增加下载入口另加一个项间距。提案中朗读取 `speakAnswer / speakStop` 较宽值，复制取 `copyMessage / copySuccess / copyFailed` 最宽值，其余三项保持默认文字。结果四舍五入，仅用于挑选测试宽度，不作为 CSS 常量。实际字体、缩放和平台应以渲染结果为准。

</details>

## 3. 桌面回答操作栏试点

### Electron 同宽对照

中文、浅色、100% 缩放、440 CSS px 操作区，保留相同的五项常驻操作，不开启双语。改动前，下载语音和录音就绪都会把「复制消息」挤到第二行，下一条消息顶部从 147.70 移到 174.95 CSS px。改动后，两个状态都保持一行，下一条消息位移为 **0 CSS px**。

![同一 Electron 窗口尺寸下的空闲、下载和录音就绪截图；左侧旧版下一条消息下移 27.25 px，右侧试点版保持原位](figures/assistant-actions-electron.png)

另用含双语及其选项的完整操作组验证：macOS、Electron 45.6.1、DPR 2，7 种界面语言 × 浅深主题 × 100% / 140% 缩放 × 6 个宽度，共 168 个基线。每个基线对比 17 个反馈状态，**2,856 次对比中最大位移为 0 CSS px，未额外换行**。宽度包括 320、440、560、760 CSS px 以及各组合实测换行临界点的两侧。140% 组同时开启减少动态效果。窄屏本来就可以换行，用户主动展开译文时也允许正文增高；两者都不等于操作反馈导致的跳动。

### 朗读与录音：始终找得到停止

| 情况 | 操作栏显示及行为 | 阶段信息放在哪里 |
| --- | --- | --- |
| 功能关闭或能力未确认 | 不显示朗读，不占一个可聚焦的空按钮。 | 保持现有能力检测，不为测宽重复读设置。 |
| 就绪 | 扬声器 +「朗读」，按下即给反馈。 | 不弹提示。 |
| 准备 / 下载 / 合成 | 同一节点显示「停止」，按下结束当前请求；不用等到出声。 | 复用 `speak` 状态卡。分别写准备、真实下载量、生成语音；未知总量不显示百分比。 |
| 播放中 | 仍是「停止」，移开指针或切换焦点后依然可见。 | 状态卡可写「播放中 · 已生成 9 段」。分段数是合成入队量，总段数是估算值，不换算成播放百分比。 |
| 录音就绪，可能仍在播放 | 「导出回答」的位置不变。「下载音频」在下次打开菜单时显示在文档格式下方，不在打开期间插入。 | 只在已保存且匹配当前内容、声线与设置时提供，不能触发新合成。若保留录音失败，明确「录音未保存，仍在播放」。 |
| 完成 / 用户停止 / 出错 | 完成和主动停止都回到「朗读」。失败保留可重试动作，错误说明与按钮名称分开。 | 只对真正失败给出原因和下一步。旧请求的回调不得覆盖后来开始的另一条回答。 |

- [朗读按钮](../../src/renderer/src/components/chat/AssistantSpeakButton.tsx)显示下一次可执行的动作，通过 `aria-description` 和提示提供阶段信息。[状态卡](../../src/renderer/src/components/SpeakDownloadToast.tsx)复用同一条通知，按阶段清除过期的进度条和动作。即使[通知队列](../../src/renderer/src/toast/toast-queue.ts)的三个位置被其他任务占满，原按钮仍能停止。
- [控制器](../../src/renderer/src/components/chat/speak-controller.ts)可能在播放结束前存好录音。[音频菜单项](../../src/renderer/src/components/chat/AssistantSpeakTrackButton.tsx)在菜单打开时检查录音，保存前再校验，复用 [ExportMenuItem](../../src/renderer/src/components/export-menu/index.tsx) 的键盘导航。代价是下载多一次点击；实机验证了键盘与指针路径，尚未用用户研究验证入口是否易找。手机操作面板仍保留独立入口。

### 同一排的其他动作

| 操作 | 试点处理 | 必须保留 |
| --- | --- | --- |
| [复制](../../src/renderer/src/components/chat/message-timeline-bubble-support.tsx)切换成功、失败文案，约 1.6 秒复位。 | 三个短标签叠在同一格，按当前语言最宽的撑开；复位也不移动。失败交代可重试，不依赖红色。 | 仅在剪贴板写入成功后提示成功；纯图标和移动端用法不额外占宽。 |
| 导出（`details/summary`）、撤销、分叉。 | 保留动作名，仅换图标并提供状态说明，忙时阻止相同请求重复发起。 | 撤销确认、目标范围与结果不变；导出菜单可关闭，取消文件选择不是失败。 |
| [双语阅读](../../src/renderer/src/components/chat/translation/AnswerTranslation.tsx) | 按「双语 / 取消 / 收起译文 / 重试 / 关闭」的本地文案预留。错误说明放在通知和控件描述里，重试仍用原按钮。 | 取消可用，译文引起的正文变化与工具栏自身偏移分开评估。 |

**实现边界**：[ActionLabel](../../src/renderer/src/components/chat/ActionLabel.tsx) 只负责文字占位，不替换原生按钮、菜单或控制器。短标签用 `inline-grid`，候选标签同放 `grid-area: 1 / 1`，未激活副本 `visibility: hidden` 且 `aria-hidden="true"`，不复制交互节点。仅暴露一个与可见动作一致的名称，结果用描述或单一状态区反馈。长阶段、错误全文、实时计数不参与占位；数字等宽也解决不了 `9 → 10` 的位数变化。

保留现有 `focus-within`、录音期间固定显示和按组换行。先让时间信息与操作分行，再让操作按原顺序换行。极窄时允许单个长标签折行，不裁掉动词。保留[手机端](../../src/renderer/src/mobile/chat/mobile-timeline-overrides.css)的复制与更多入口、直接子元素样式约定及触控热区。不要给每条历史回答加宽度监听器或逐帧测量；只有当前活跃的回答和状态卡需要订阅高频进度。

## 4. 第二批与不必重做的部分

| 位置 | 决策 | 最有价值的检查 |
| --- | --- | --- |
| [离开设置时的草稿弹窗](../../src/renderer/src/components/SettingsDraftLeaveDialog.tsx) | 第二批。现有按钮文字稳定，失败说明会插在按钮上方。让说明与失败提示共用按译文预留的区域，失败时保留草稿和重试入口。 | 让保存失败，确认弹窗未关闭、焦点可恢复、「放弃修改」没有移到原「保存更改」的位置。长错误宁可扩展也不截断。 |
| [请求 Kun 更新 Agent](../../src/renderer/src/components/ade/AgentUpdateHelpButton.tsx) | 复用现有保留文字、同尺寸换图标、阻止重复提交的模式。 | 快速双击只发起一次；减少动态效果时，静态图标和状态说明仍然可辨。 |
| [会话滚动](../../src/renderer/src/components/chat/use-timeline-scroll.ts) | 保留已有跟随与历史锚点逻辑，不另加自动滚底。按线程区分草稿、展开与阅读位置，不假设每种状态都已恢复。 | 上滚后流式增长不拉回底部，前插历史保持阅读锚点；切 A → B → A 检查各自展开项，明确发送新消息后才重新判断跟随。 |
| [额度数字](../../src/renderer/src/components/usage/QuotaNumber.tsx) | 复用已有变化位对齐、突发刷新直接显示最终值、减少动态效果降级。 | `99 → 100`、切换计价单位、刷新失败；真实 0、未知值和上次有效值不可混为一谈。 |

动效只说明变化，不用于掩盖位移。优先复用[实际主题变量](../../src/renderer/src/styles/base-shell/tokens-window-workspace.css)和局部颜色、透明度过渡。已有 [减少旋转动画](../../src/renderer/src/index.css) 和 [设置按钮降级](../../src/renderer/src/styles/settings-buttons.css)，不能据此假设所有动效已覆盖。不要为看完动画延迟成功反馈。

## 5. 怎样验收

1. **固定场景。** 选一条已完成回答，分别开关撤销、分叉、朗读与录音保存。用可控的模拟请求，不需要下载语音模型或写真实文件。分别在 320、440、560、760 CSS px 的操作区及真实换行临界点两侧测试。每轮固定语言、缩放和容器宽度。
2. **看位置。** 字体加载完毕、功能可用性已确认后记录空闲基线。按 `data-assistant-action` 配对，在 `[data-assistant-action-buttons]` 内量实际按钮或 `summary` 的 `getBoundingClientRect()`，同时量 `[data-assistant-action-row]`、行数和下一条消息顶部。测状态切入、停留、复位各阶段，不能只比较操作前和结束后。
3. **建议通过线。** 单纯的反馈切换中，持续存在的控件各边与基线相差不超过 1 CSS px，无新增换行、溢出、遮挡或焦点丢失。用原点击点复查仍命中同一操作。用户主动改宽、改字号或展开正文后重建基线。不要仅看页面 CLS，它可能漏掉紧接点击的位移。
4. **看操作。** 用键盘验证 Tab、Enter、Space 和菜单 Escape；焦点回到合理入口，屏幕阅读器读到动作而非重复文案。准备中就停、播放中保存录音、旧请求晚到、连续复制、导出取消、失败后重试、通知满载都要覆盖。不要逐段朗读进度。
5. **看边界。** 优先中、英、俄，发布前覆盖[全部界面语言](../../src/shared/app-locales.ts)、浅深主题、默认和放大字号、减少动态效果。手机单独检查复制和更多，不要求复制桌面排列。

### 复测命令

在仓库根目录运行以下命令，启动独立的 Electron 窗口，使用临时用户目录。不要在用户正在工作的窗口里挂载测试场景。

```bash
KUN_COMPOSER_EVIDENCE=dist/assistant-actions \
  node scripts/smoke-composer-scaled-controls.mjs --electron --actions-only
```

[隔离场景](../../src/renderer/src/components/chat/AssistantActionsSmokeFixture.tsx)渲染实际消息组件、样式、语言资源、菜单和通知，模拟语音、翻译、剪贴板及文件操作，不下载模型，也不读写真实会话。[检查脚本](../../scripts/smoke-assistant-actions.mjs)输出截图、`geometry.json`（各状态坐标）与 `summary.json`（矩阵汇总）。除布局矩阵外，单独检查提前停止、过期回调、录音就绪、菜单焦点、取消与重试、防重复提交、复制复位、译文展开收起，以及手机样式的复制和更多热区。这不是语音质量、真实文件保存、读屏器或手机真机测试。

以下定向用例验证状态、结构和部分键盘行为，**不测实际像素**：

```bash
./node_modules/.bin/vitest run --maxWorkers=1 --no-file-parallelism \
  src/renderer/src/components/chat/{AssistantSpeakButton,speak-controller,speak-track,MessageTimeline.actions-layout,AssistantExportButton,translation/chat-translation,use-timeline-scroll.behavior,TimelinePrependAnchor,composer-subscription-quota-model}.test.ts \
  src/renderer/src/components/{usage/QuotaNumber,settings-draft-navigation,export-menu/export-menu}.test.ts \
  src/renderer/src/toast/toast-queue.test.ts src/renderer/src/locales/locale-resources.test.ts
```

**新案例的记录格式：** 用户刚做了什么 → 下一次点击应做什么 → 哪些位置与数据必须保留 → 允许发生什么变化 → 如何制造慢请求或失败 → 如何判断通过。先写明这六项，再决定是否需要新组件。
