# kundive · macOS 语音屏幕助手实施与验收

**已接入 Kun，常规构建只开放指引和演练。** 实验室入口默认开启，不等于授权录音、读屏或操作。原生助手面向 macOS 13+，按需启动。真实操作的代码已接入，但主进程和 Swift 都默认拒绝执行；正式签名安装包的权限、接管和急停仍需在用户监督下验收。

在 Kun 仓库内独立实现、构建和维护。不依赖参考仓库、另一套 Python 服务或额外的模型账户。初始调研基线为 Kun `c8621354a` 及当时的工作区。[M0 隔离测试记录](kundive-m0-results.md) 与下文产品集成测试是两组不同证据。

## 本机验收包：先验证一笔写入

在已安装项目与 `kun` 依赖的 macOS 构建机上，使用项目支持的 Node 和 Xcode 命令行工具运行：

```sh
node --test scripts/build-kundive-{helper,macos-acceptance,windows-acceptance}.test.cjs
node scripts/build-kundive-macos-acceptance.cjs
```

只在临时副本中打开主进程和 Swift 的操作构建开关。每次成功后输出到新的 `.cache/kundive-macos-acceptance/local-*/`。以脚本最后打印的路径为准，同一目录中应有：

- `KunDive Acceptance.app`：本机架构、独立包 ID、临时签名（ad hoc），不是已公证的发行版。启动引导在导入 Kun 前为此进程及子进程设置单独的 HOME 和应用数据根目录 `~/Library/Application Support/KunDive Acceptance`，不复制正式版的设置或登录凭证。重建后仍使用同一验收配置。不要使用真实项目或日常账号做首次验收。
- `KunDive Draft.app`：独立的 AppKit 窗口「KunDive 测试草稿」，只有「标题」和「预览」两个测试控件，关闭即丢弃。没有保存、提交或联网功能。
- `checks.json`：版本、架构、签名类型及构建摘要。打包时还检查主进程开关、隔离入口、声明的用途、签名和助手 `ping`。这些检查不打开 UI、不申请权限、不发模型请求，**不等于真人试用通过**。

**由用户监督验收**：先打开 Draft，再打开 Acceptance。按下方步骤在验收版中单独选择测试模型和「单窗口 → KunDive 测试草稿」，先只勾选控件，不分享图像。保留草稿可见，不要让面板挡住控件。先用「演练」核对目标和文字，再在策略允许时选「帮我操作」。

1. 先用文字「把标题改成周报」。检查目标、字段和替换值后仅批准本步。确认标题从「草稿」变成「周报」，不用回车，不保存。看实际窗口和本地核验结果，不以模型的完成描述为准。
2. 重新打开空白测试窗并重新选窗，用「持续操控」说同一句话，批准前改口「不对，改成月报」。旧批准必须失效；只批准新提案，只能看到「月报」被写入一次。问「帮我改标题」时若模型追问，可直接答「季报」。
3. 分别说「打开预览」「关闭预览」。核对提案中开关方向，分别批准，检查复选框先选中再取消。说「等一下」应暂停任务，仍在收音；默认切走面板应停麦。返回后需手动恢复，旧批准不能复用。最后点停止。
4. 单独测试「全桌面 → 帮我操作 → 仅分享控件」的「打开浏览器」。先确认允许向该模型分享桌面范围，以及默认浏览器启动可能恢复上次的页面。不想启动时在提案处取消。只有整句最终直接指令能提出本地启动，不能附带网址、参数或路径。Drive 开始仍需有效模型；本地启动本身无需选窗或发规划请求，收到系统回执后结束，不继续读取浏览器。

**如果还是只读**：先看原因。普通构建需换验收包；助手不匹配需使用同一套构建；本机策略要求 `danger-full-access` 且审批策略为 `always / on-request / untrusted / auto`（现有标准预设仅 `full-access` 满足）。这个策略也影响其他工具，验收包不会替你改权限，不要为测试放宽正式版或组织策略。系统权限另查：控件读取需辅助功能，操作还需输入监控，系统听写需麦克风和语音识别，分享图像才需录屏。签名变化后如需重新授权，请先核实具体应用与助手。若显示「结果未知」，先人工核对，不盲目重试。

## 1. 怎么使用

**[Live · 单窗口通话与操控](kundive-live.md)**：没有 Live 账号也能选 ASR，用系统听写、普通模型和本机播报对话；使用 WebRTC 则选择 Gemini 或 OpenAI 直连账号，分别授权持续收音和窗口画面。默认仅对话。WebRTC 演练或操作还需规划模型、系统听写和单独的语音指令与控件摘要授权。演练不写入；上方验收版在策略允许、辅助功能与输入监控就绪后可逐步批准操作。插话可改口。默认切走面板结束通话；按 Esc、点停止或满 5 分钟也会结束。连接和规划均可能计费。

**单窗口后台收音（默认关闭）**：Drive、ASR 和 WebRTC 均须在每次启动前单独授权。等面板显示「后台收音」再切换应用。仍只共享所选窗口，旧提案失效，操作必须回到面板重新核对并批准。全局急停 `⌘⇧F8`，快捷键冲突时不启动。最小化、隐藏、锁屏或休眠也会结束。

**浮条直接输入（需已开放实际操作的安装包）**：在初始浮条输入「帮我打开浏览器」，按回车或点发送。核对系统默认浏览器名称后点「仅批准本步」。这是一次本地启动，不需要预先打开浏览器、选模型或分享窗口；不接受网址、命令行或程序路径。批准前失焦、取消或超时均不执行。启动请求交给系统后允许浏览器取得焦点，本次任务结束，不继续读屏。

其他桌面任务会在浮条显示接收模型和分享范围。确认后按回车以「全桌面 · 帮我操作」提交，分享指令、筛选后的应用名和窗口标题、目标窗口控件摘要及已核验动作，不分享截图；写入仍逐步批准。想使用指引、演练、单窗口或听写草稿时，点浮条的设置按钮。只读构建和不允许操作的本机策略会在浮条提示原因。

**手动设置与语音操控**

1. 在本机 Mac 的 **设置 → 实验室 → 操控电脑 → kundive · 语音屏幕助手** 选择模型。可搜索供应商、账号和模型；与聊天选模独立。系统听写无需购买或配置转写服务。未选模型或模型目录暂不可用时，也可以先听写草稿。
2. 点击侧栏底部**专注模式右侧按钮组第一个图标**。重复点击聚焦同一悬浮面板。面板也可换模型，修改同步到设置，不覆盖其他未保存草稿。
3. 在面板检查权限，按需授权，再列出并选择一个窗口。选窗后重新勾选本轮要分享的内容。纯文本模型需要辅助功能控件摘要；支持看图的模型可以只分享窗口图像，或两者都选。权限已授予也不会自动勾选。
4. 点击胶囊麦克风或面板的「开始听写」，首次使用按 macOS 提示允许麦克风和语音识别。说「标题在哪里？」时可以看到文字随识别更新。结束后可修改草稿，核对窗口、账号和分享内容，再点「分享并开始」。**指引**返回说明或标注，**演练**可显示拟操作的控件和内容，两种模式都不写入。有操作权限的构建可以先选「帮我操作」，逐步核准每个动作。
5. 单次任务结束或退出持续操控时释放原窗口。要跨应用接着问，重新选窗，确认分享范围，并按需勾选「本轮附上上面的回复」。只附上一条可见回复，不转送先前截图、控件表、动作记录或授权。该选项默认关闭，仅对同一连接、账号、模型与目录版本的指引和演练有效。
6. 面板可随时停止或关闭。关闭实验室开关还会关闭面板、回收原生助手并隐藏入口；保留有效的选模配置，不恢复上次任务。[Windows 客户端](kundive-windows.md) 也提供本机入口。Linux 和远程 Web 不显示卡片、入口或搜索项。

### 单窗口多步操作

选择一个窗口，勾选分享控件摘要，先用「演练」试一句：「把标题改为周报，副标题改为进度，开启预览」。如果三个控件都可用、名称唯一，且不需要等前一步显示新内容，模型可以一次给出完整的 2–4 步方案。无需自己写代码。演练会按顺序列出动作和拟写入的文字，只标出第一处，不会写入。

已开放「帮我操作」的构建会显示 `1/3`、`2/3` 等进度。一次只批准当前一步。下一步开始前，KunDive 会重新读取窗口并核对剩余目标。改口、暂停或接管会作废余下方案；目标失效或结果无法核验时停止，不自动重试。已经核验的操作不会回滚，中途停止时请按回执检查窗口。全桌面、纯图像、指引和只读的语音预判不使用多步脚本。

### 持续操控（Drive）

在面板选好规划模型、窗口、模式和本次分享范围，选择 macOS 系统听写，输入框留空，关闭「本轮附上上面的回复」。点击「持续操控」，等麦克风显示「正在聆听」再说话。单窗口会话只绑定这一个窗口和账号。切换授权范围前先结束会话。全桌面模式会分享筛选后的应用名和窗口标题，等整句最终转写后才进行选窗；不代表持续分享桌面视频。想先试试效果，可以选「演练」。

| 说话或操作 | 应用行为 |
| --- | --- |
| 「把标题改成周报，然后……」 | 已稳定的完整短句可以提前提交规划并定位控件。你继续说话时麦克风保持开启。初步结果不能批准写入。 |
| 「帮我找一下当前页面的标题位置……」 | 单窗口里，即使还没有标点，稳定增长的查找、解释等长句也可以先读屏、指示位置。完整指令到达后重新观察，预览不能直接变成写入。 |
| 「另外检查页面上方的日期格式」 | 追加到当前任务；较长的查询也可以提前只读预览。已提交给系统的操作先等核验结果；无法核验就停，不重复执行。 |
| 「新任务：查看目录」→「切回上一个任务」 | 在同一授权范围内切换。重新按先前的用户指令规划，不恢复旧审批、窗口令牌或鼠标位置。不是同时执行两个任务。 |
| 「刚才做了什么？」 | 本地列出当前及最多 5 个之前的任务和简短回复，不另发模型请求。列表是对话回顾，不是执行凭证。打断待批准任务后说「继续」可重新观察、申请新批准。 |
| 「屏幕标注：这里要核对」或「在屏幕左边用蓝色标注“重点”」 | 整段识别后，在鼠标所在屏幕本地逐字显示，不抢焦点、不往应用输入。下一次开口、暂停、结束或「清除标注」会清除；最多 160 个 UTF-16 码元。 |
| 「回看两分钟前的截图，标题是什么？」 | 需提前开启截图记忆。只把时间最近的一张历史图交给所选视觉模型，显示当时的文字说明，不会据此执行，也不用当前画面冒充历史。 |
| 「不对，改成月报」 | 重新开口就暂停原任务，旧的审批失效。根据新指令重新观察窗口和规划。 |
| 模型追问「新标题是什么？」后回答「月报」 | 只带上原请求和待答问题，重新观察。若已选定桌面目标则重新核验原窗口，不按同名标题另找窗口。问题本身不能提供可写入的值。 |
| 「等一下」「暂停」 | 暂停操作并保留收音。此时说「继续」会重新检查窗口，不复用上次的操作批准。 |
| 「停止」「取消」 | 结束任务和收音。也可随时点击停止或在面板里一秒内按两次 Esc。停止后输入框保留最近一条已确定指令。 |
| 键鼠接管 | 在原生操作监听期间接管会中断任务。接管后须点击按钮恢复。若动作已提交而结果无法核验，立即结束并提示检查，绝不自动重试。 |

**截图记忆默认关闭**。单窗口选视觉模型、勾选分享窗口图像后，单独勾选本次持续操控的截图选项。只保留经过检查的单窗观察图，空闲聆听时约每 15 秒补采一次；补采不调用规划模型。暂停时不补采；仅当另行授权后台收音时，切换应用后仍会补采原窗口。主进程内存最多保留 5 分钟、30 张、16 MiB 的 Base64 内容，任一上限先到就淘汰旧图；退出会话清空。回看允许约 ±15 秒误差，不是连续录像或图片浏览器。请勿选择敏感窗口；已发给服务商的数据不能通过清空本地缓存撤回。

持续操控中会把识别出的稳定短句和已授权的窗口内容交给所选模型。改口可以取消旧请求，已经发出的数据无法收回。普通 Drive 收音期间关闭语音播报，避免扬声器声音被当成新指令。默认单窗口 Drive 切走时关闭麦克风，丢弃临时转写和旧批准。30 秒内回到面板并手动点「恢复」才可重新收音；超时、全桌面失焦、隐藏、锁屏、失去麦克风、静音 90 秒或整场达到 5 分钟都会结束。权限弹窗占用焦点期间不会开始收音。单段连续发声上限为 45 秒。听写可能受噪声、语言和系统识别延迟影响，急停优先使用停止按钮或双 Esc。

### 说完发送

选好模型、窗口、模式和分享范围并清空输入框后，点击「说完发送」。说出一条指令，例如「把标题改为周报」。面板在检测到文字且停顿约 1.5 秒后结束收音，也可以点「立即结束并发送」。只有取得最终文字、面板仍在前台、目标与分享范围保持一致时才提交。系统提早结束或 30 秒超时后得到的文字只留作草稿。选窗、授权、审批均不能用语音代替。实际操作时，文本替换会覆盖目标输入框的内容，批准前请核对。

### 语音选项

- 听写语言默认跟随 Kun，可在语音选项里切换本次会话的听写语言。支持时强制使用本机识别，否则 macOS 可能将音频交给 Apple。详见 [Apple 设备端识别说明](https://developer.apple.com/documentation/speech/sfspeechrecognizer/supportsondevicerecognition)。系统听写失败时可直接打字，也可主动切换到已配置的转写服务，面板不会自动改投其他服务。
- 可选面板内 `⌃⇧` 加字母按住说话、按停顿分段的连续听写或本机语音播报。连续听写只追加草稿。系统普通听写每次最多约 50 秒，连续模式单段最多 30 秒。Esc、失焦、隐藏或关闭面板会取消当前录音，不注册全局热键。
- 若拒绝授权，可在「系统设置 → 隐私与安全性」下分别检查麦克风和语音识别权限。开发版与安装版使用不同的应用身份。开发启动会在缓存中准备附有用途说明的 Electron 副本，不改动已安装应用或依赖。自行指定 `ELECTRON_EXEC_PATH` 时需要该宿主包含两项用途说明。

## 2. 自研范围与维护方式

**不照搬，也不重做 Kun 已有的东西。** 直接维护上游分支会让团队长期同步两套供应商、凭证、安装包和进程生命周期。反过来，只把现有聊天控机工具包一层 UI 也不够：[当前驱动](../src/main/computer-use/cua-driver-controller.ts) 使用主显示器桌面目标，而 kundive 要求只看、只操作用户选定的窗口。

| 维护对象 | 由谁负责 | 如何控制改动范围 |
| --- | --- | --- |
| 模型连接、账号、语音、设置、用量与输入仲裁 | 沿用 Kun 现有模块 | 新增供应商只改公共适配器；不在 kundive 里按品牌分支，不新存密钥。 |
| 用户流程、步骤协议、动作审批、暂停与恢复 | kundive 的 TypeScript 模块 | 一个主进程会话控制器负责状态，面板只显示状态和发出用户意图。更新模型提示词不重写 Swift。 |
| 听写、单窗口采集、控件定位、执行前复核、接管检测 | 一个按需启动的 Swift 辅助程序，听写独立进程 | 只调用系统框架，不持有模型凭证。音频由系统语音服务处理，桌面控制进程不接收音频。 |

**独立维护的验收条件**：只检出 Kun 仓库就能构建、测试和打包；kundive 不依赖相邻仓库、额外 Python 环境或第二套账号配置。界面、提示词、步骤格式、代码和测试样例均由我们编写。以后看到值得借鉴的改进，先把用户可观察的行为写成回归用例，再决定是否独立实现，不跟踪或合并上游分支。

主进程通过 [KundivePorts](../src/main/kundive/ports.ts) 分离验证、模型请求、原生通信和状态发布。普通单测使用本地替身；原生协议和应用包另验。更改协议时同步更新 [TypeScript 端](../src/main/kundive/native.ts)、[Swift 端](../native/kundive/product/Session.swift) 和测试。产品协议当前为 v2，不使用 M0 探针的 v1。

### 2.1 源码调研记录（仅作设计参考）

参考 Freefall `98e1c32`，以下路径相对该仓库根目录。原名仅用于标识研究来源，不出现在产品界面、配置、协议或包名中。

| 源码入口 | 原项目实际做法 | Kun 取舍 |
| --- | --- | --- |
| `app/Sources/FreefallApp/{main,AppState,PopoverView}.swift` | 菜单栏、⌃Space 按住说话、文字输入、授权说明、首次演练、任务和语音反馈 | 换成 Kun 侧栏入口和随桌面显示的小面板。首版支持面板按住说话，不默认抢占 macOS 输入法快捷键。 |
| `app/Sources/FreefallClient/{BrainProcess,BrainConnection,ClientSession}.swift` | 原生端管理本地 Python brain，通过 `/v1/session` WebSocket 传媒体、命令与回执；客户端再次检查模式和执行许可 | 保留会话、回执和停止语义；不引入第二套服务、端口、Keychain 或 API Key 管理。 |
| `src/freefall/server/{session,dispatch}.py`、`src/freefall/brain/{loop,prompt}.py`、`src/freefall/safety/gate.py` | 简单口令有本地快路径；模型可流式输出多条命令，逐条评估，检查画面是否过期，动作后根据新观察继续 | 只用用户选中的规划模型；一次返回单步或完整的单窗动作序列，先校验再操作，不边生成边操作，也不暗中调用另一个判断模型。 |
| `app/Sources/FreefallClient/{Capture,FrameGate,Elements,Executor}.swift`、`app/Sources/FreefallCore/CapturePlan.swift` | ScreenCaptureKit 采集、变化检测、应用私密模式、编号的辅助功能（AX）控件表，执行前重读目标。原项目默认整屏 | Kun 首版只处理用户选中的一个窗口，按步骤采集。优先用控件编号，不能可靠定位就不点；不自动扩大到整屏。 |
| `app/Sources/FreefallCore/Safety.swift`、`app/Sources/FreefallClient/{InputTap,ClientSession}.swift` | 人手接管、双 Esc、清队列、作废旧命令和释放输入；Drive 没有可用的接管监听就拒绝启动 | 急停、目标过期、权限撤回是执行模式的上线条件，不依赖模型自律。 |

参考项目的 Guide、Dry-run 和 Background 分别对应指引、演练和受限的单窗操作。单窗口授权不会被扩大到全桌面。全桌面任务由模型在已打开的可用窗口中逐步选择目标，不能直接执行启动应用的命令。本地打开默认浏览器不经过模型规划。

参考仓库的 `app/Package.swift` 以 macOS 14 为目标，不据此直接变更 Kun 的支持版本。独立设计用例覆盖 `app/Tests/FreefallCoreTests/{ElementTableTests,SafetyTests}.swift` 和 `app/Tests/FreefallClientTests/ProcessIdentityTests.swift` 暴露的边界：控件名称或位置变化、输入接管、进程号被复用。当前方案不移植源文件；如以后确实引入其代码或测试，单独评审来源，按 `LICENSE`（MIT，Copyright (c) 2026 Freefall contributors）保留声明和完整许可，登记 `THIRD_PARTY_NOTICES.md`。

### 2.2 SayHand 连续交互对照

参考 [SayHand `b3b1a5b` 的 Live 说明](https://github.com/Lenfaa/sayhand/blob/b3b1a5b40f056e06873fd52cc32d33f66c32c4c8/README.zh-CN.md#多早动手)。它可持续发送声音和屏幕，按时机判断提前尝试可撤回操作。[任务循环](https://github.com/Lenfaa/sayhand/blob/b3b1a5b40f056e06873fd52cc32d33f66c32c4c8/src/agent.rs)定义了最近 8 个任务、2 小时的上下文上限；[屏幕历史](https://github.com/Lenfaa/sayhand/blob/b3b1a5b40f056e06873fd52cc32d33f66c32c4c8/src/frame_history.rs)筛选稳定画面并去重，最多 40 页、30 分钟。[标注](https://github.com/Lenfaa/sayhand/blob/b3b1a5b40f056e06873fd52cc32d33f66c32c4c8/src/annotate.rs)与输入执行分离。

KunDive 不依赖实时音视频模型。[本次任务记忆](../src/main/kundive/drive-history.ts)只保留有限指令和回复，回切只恢复用户的话；[回看](../src/main/kundive/frame-review.ts)只有文字回答路径；[文字浮层](../src/main/kundive/annotation.ts)对字素分段显示，遵循系统减少动态效果设置。提前观察与实际写入分开，后者仍需当前授权、最终指令和逐步批准。

[SayHand 的动作协议](https://github.com/Lenfaa/sayhand/blob/b3b1a5b40f056e06873fd52cc32d33f66c32c4c8/src/action.rs)允许一次回答包含多个动作。KunDive 借鉴的是一次规划、本地顺序执行的做法，而非授予通用 Code Mode 桌面权限。`act` 是严格校验的 JSON 动作列表，不解释 JavaScript、Shell 或嵌套脚本。

[三步对照测试](../src/main/kundive/session.test.ts)用相同的模拟表单和操作比较两条路径：逐步规划调用模型 4 次（含最后的完成判断），本地观察 4 次；完整脚本调用模型 1 次，本地观察 3 次，最后用原生回读结果生成回执。两条路径都要批准和核验 3 次。这是请求次数对照，不代表端到端耗时减少了相同比例。[Drive 集成测试](../src/main/kundive/drive.integration.test.ts)另覆盖语音定稿、审批时改口和写入途中插话。

## 3. Kun 的具体接入点

### 3.1 设置、侧栏和隔离面板

- [实验室类型](../src/shared/app-settings-types-kun-lab.ts)、[默认值](../src/shared/app-settings-kun-lab-defaults.ts)、[合并逻辑](../src/shared/app-settings-kun-merge.ts) 和 [IPC 校验](../src/main/ipc/app-ipc-schemas/settings-lab.ts) 使用 `agents.kun.lab.kundive`，仅保存 `enabled` 和 `providerId / accountId / model`。缺失时默认开启，显式关闭会保留。不保存窗口、系统授权或会话记录。
- [实验室](../src/renderer/src/components/settings-section-laboratory.tsx) 按实际可见功能计数；[设置搜索](../src/renderer/src/components/settings-navigation.ts) 与 [侧栏入口](../src/renderer/src/kundive/KundiveLauncher.tsx) 均区分本机 Mac、Windows 与远程端。开关关闭时卡片仍可见。[共用页脚](../src/renderer/src/components/sidebar/SidebarStandardFooter.tsx) 覆盖账号 Dock、普通、场景布局；[Dock 样式](../src/renderer/src/components/account/kun-account-dock.css) 为窄侧栏留出空间。
- [主进程注册及设置保存](../src/main/main-ready-ipc-full.ts) → [工作台身份与生命周期](../src/main/kundive/host.ts) → [面板](../src/main/kundive/panel.ts)。只接受当前本地工作台主帧的打开请求；面板使用独立非持久分区、沙箱、上下文隔离、受限本地资源和[专用 preload](../src/preload/kundive.ts)，不能调用通用工作台 API。只有面板拿到临时选窗编号，工作台只接收阶段、设置导航和选模变更。
- [面板](../src/renderer/src/kundive/KundivePanel.tsx) 与[实验卡](../src/renderer/src/components/settings-section-lab-kundive.tsx) 共享绑定；[同步逻辑](../src/renderer/src/kundive/use-kundive-settings-sync.ts) 区分已保存选项和未保存草稿。[引用扫描](../src/shared/app-settings-provider-references.ts) 与[供应商删除清理](../src/renderer/src/components/settings-section-providers-profile.ts) 处理失效引用。

### 3.2 独立选模与隐私边界

[设置目录](../src/renderer/src/kundive/kundive-models.ts) 和 [Main](../src/main/kundive/runtime.ts) 根据 `/v1/model-connections` 的连接状态、账号、凭证可用性和能力证据筛选。不限定品牌，支持自定义对话模型；不是每个已配置的端点都能安全地单独推理。

| 类型 | 允许范围 |
| --- | --- |
| 可直连的 `http`、`gemini-code-assist` 对话模型 | 按明确的供应商、账号和模型请求。两个同名模型不合并。无密钥的本地 HTTP 服务也须在目录中处于可用状态。 |
| 图像能力明确且证据未过期 | 用户勾选后每步最多一张所选窗口的 JPEG，解码后 ≤ 1 MiB、每边 ≤ 4096 像素；可同时分享控件摘要。 |
| 纯文本或视觉能力不确定 | 只发已授权的脱敏控件摘要，不发图；未获授权或没有可用控件时停止，不退回整屏。 |
| 媒体专用模型、自动路由、嵌套路由、需启动完整 Agent 或不能绑定账号的连接 | 不作为规划选项。不改聊天默认值，也不暗中切换到另一连接。 |

[专用契约](../kun/src/contracts/kundive-step.ts) 和 [内部路由](../kun/src/server/routes/kundive-step.ts) 使用 `POST /v1/internal/kundive-step`，没有扩展通用 `/v1/model-requests` 的权限。Main 只向本地 Runtime 发出带令牌的请求，禁止重定向。通用 Renderer 和远程转发没有这个入口。排队前和发送前复核账号、配置版本与元数据版本；不启用工具、自动重试或跨连接回退。使用公共模型适配器和用量记账，不把原图、控件树或音频写入聊天记录。启用云端服务时，勾选的内容仍会发送给相应服务商。

### 3.3 语音、窗口与操作

- [原生听写](../native/kundive/product/Dictation.swift) 通过 AVAudioEngine 和 SFSpeechRecognizer 处理麦克风数据。普通听写每个片段单独启动 `kundive-helper --dictate`，不进入桌面控制命令循环。主进程先处理麦克风授权，助手申请语音识别权限，授权弹窗关闭且面板重新获得焦点后才开始采集。只通过专用管道推送就绪状态、音量、临时文字、最终文字和有限的错误码。取消或父进程断开后退出。
- [主进程](../src/main/kundive/dictation.ts) 限制单次录音和消息大小，终止后先释放录音占用，再向隔离面板通知结果。[面板](../src/renderer/src/kundive/use-system-dictation.ts) 按片段编号丢弃过期事件。普通听写的临时文字只替换预览。最终指令和手动输入走同一条受控规划路径，模型不需要支持音频。
- [持续听写](../native/kundive/product/DriveDictation.swift) 在一个独立的 `kundive-helper --drive` 进程中保持 AVAudioEngine 运行。以约 20 毫秒为窗口检测音量，保留约 300 毫秒的前导音频。连续达到发声阈值约 60 毫秒即发出插话信号，约 650 毫秒静音后分段。以上是检测参数，端到端延迟还受系统缓冲和调度影响。上一段等待最终结果时仍可检测下一次开口。按顺序处理的音频队列有上限，识别失联、设备变化或截断风险都会停止。
- [Drive 主进程](../src/main/kundive/drive.ts) 接收原生事件，[断句与本地口令](../src/main/kundive/drive-command.ts) 处理七种界面语言的短口令。连续两次识别前缀相同且出现断句边界，或较长的中英文只读请求稳定增长时，单窗口每段最多提前规划一次。实际写入仍要求本段最终文字、没有更新的在途语音、有效的单步批准及原有执行资格。对临时结果的更正会撤销旧请求、待批准动作和标注，后续操作需要新的窗口观察。语音无法批准写入。
- [Drive 悬浮窗](../src/renderer/src/kundive/DriveHud.tsx) 显示识别中的文字、已确定指令、任务步骤、分享的目标和接收模型。启动 IPC 只接受目标、模式、分享范围、模型绑定、可选听写语言和单窗截图记忆授权。音频不进入规划请求，视觉模型按原有授权接收单窗图像，未增加全桌面视频流。
- 手动选择其他转写服务时，沿用 [useVoiceCapture](../src/renderer/src/components/chat/use-voice-capture.ts) 和 [Main WAV 转写](../src/main/kundive/speech.ts)，音频发往显示的转写服务或已就绪的本地 Whisper。此模式需手动提交文字。
- [原生窗口目录](../native/kundive/product/Windows.swift) 绑定进程实例、窗口、位置和显示器。按授权使用 [Accessibility](../native/kundive/product/Accessibility.swift) 扫描最多 256 个控件、用 [ScreenCaptureKit](../native/kundive/product/Capture.swift) 采集单窗图像。只分享图像时不额外读取 AX。检测到不安全的窗口、控件或画面时拒绝发送；敏感文本与条码检测可能漏判，不能当作绝对脱敏保证。
- [规划协议](../src/main/kundive/plan.ts) 支持 `point`、`highlight`、`ask`、`done` 及模式允许的 `focus / press / setText`。单窗演练和操作还可返回 `act`，仅含后面三类动作，且总步数不得超过本轮剩余预算。脚本先整体验证，再逐步用新观察复核剩余控件的编号、角色、唯一标签、可用操作及开关方向。不会按名称重找已消失的控件。图像矩形只用于标注，不转为鼠标点击。写入内容须出现在用户本轮指令中。危险动作和无法定位的目标拒绝执行。
- [会话](../src/main/kundive/session.ts) 每轮最多 8 步、每步推理最多 30 秒。每次批准只对当前标注、目标和参数有效，30 秒过期。执行路径为重新验证 → 取得独占输入 → 启用接管监听 → 原生复核 → 一次 AX 动作 → 回读 → 若需下一步则重新观察。重复无进展会停止；结果未知不重试，不承诺撤回已经交给系统的操作。
- [输入仲裁](../src/main/remote-desktop/input-arbiter.ts) 同时服务于[远程人控](../src/main/remote-desktop/engine.ts)、[聊天控机](../src/main/computer-use/computer-use-bridge-service.ts) 和 kundive。等待模型或审批时不占用桌面；期间即使其他控制方已释放，旧观察也因代次变更而失效。kundive 不修改通用 `computerUse` 开关，不直接调用桌面驱动。

### 3.4 权限、停止和发布条件

| 触发 | 需要的权限或检查 |
| --- | --- |
| 打开面板、选模 | 普通包不启动原生助手。构建与策略均允许时，macOS 验收包会用 `ping` 检查助手明确返回 `canOperate: true`；不录音、不读取窗口、不发规划请求。 |
| 用户检查权限或列出窗口 | 按需启动 Swift 助手；Main 与实际调用方分别预检。列窗需要辅助功能或录屏权限。 |
| 语音输入 | 用户主动录音。系统听写需要麦克风和语音识别授权，手动选择其他服务时需麦克风许可和就绪的转写配置。 |
| 提交本轮 | 控件摘要需辅助功能；图像需屏幕录制及明确的视觉能力。每轮至少勾选一项。 |
| 真实操作 | 常规构建禁用。验收构建也要求已打包、符合本地沙箱和审批策略、辅助功能与输入监控均可用、明确选窗、逐步确认、接管监听就绪并通过原生校验。 |

主进程与 Swift 分别检查执行条件，指引或演练的观察不能升级为写入许可。[原生监听](../native/kundive/product/Interruption.swift) 只在受控操作时启用，不回传原始按键。接管时暂停，1 秒内双 Esc 急停；若副作用已经在途，报告结果未确认。恢复必须手动触发并重新观察。锁屏、休眠、停用或关闭面板会取消任务并释放资源；断联通过管道 EOF、3 秒心跳、15 秒看门狗处理。仅管理本次启动的子进程。

开关提案必须指定 `desired`，并与原生助手返回的当前状态不同。动作前重新检查原状态，动作后核对是否翻转。操作和演练模式的 `done` 显示本轮本地已核验动作数，零次写入不显示模型自称的成功消息；模型追问与执行回执分别显示。实际打开默认浏览器只报告系统是否接受请求。

## 4. 验收记录与复现（既有基线，非本机验收包的实测结论）

| 检查 | 此次结果 | 证据边界 |
| --- | --- | --- |
| [M0 独立探针](kundive-m0-results.md) | 初次连续 3 轮通过，集成后复跑通过；两种输入定位同一标题框，最大边缘差 1 pt，拦截请求实际送达 0 次 | 自有测试窗口与本地假模型；不是用户桌面或真实输入。 |
| UI、主进程、IPC、聊天控机与远程仲裁 | 24 个文件，398 项通过 | 包括绑定同步、拒绝旧授权、跨应用接续选择、停止及模型切换。 |
| Runtime | 5 个文件，38 项通过 | 使用测试连接，未向真实供应商发请求。 |
| 原生与打包 | Swift 145 项合成检查、50 项打包相关测试通过；arm64、x86_64 均已构建 | 交叉编译不等于在 Intel Mac 上运行。 |
| 集成构建 | 主进程、渲染端、Runtime 类型检查及 Electron Vite 构建通过 | 另有非阻断构建警告。 |
| [隔离面板冒烟](../scripts/smoke-kundive-panel.cjs) | macOS arm64 测试包通过 | 临时签名、隔离配置、实际构建的 preload 和面板、原生权限预检；验证重复打开、窄窗口、选模同步、停止、关闭后拒绝重开。后台验证了有效选窗下拒绝启动听写，以及合成语音状态下的显示、审批禁用和停止。未验证前台真人收音。 |
| [系统语音预检](../scripts/smoke-kundive-speech.cjs) | 开发版和打包布局的临时应用通过 | LaunchServices 启动，中文识别语言受支持。两项权限检查前后均为尚未询问。没有真人语音或已安装发行版授权验证。 |

工作区通用检查不是全绿：对失败文件复测后，`kun/src/runtime/acp/acp-client-host.test.ts` 两项权限策略断言仍失败（本次运行第 476、516 行）。未为本功能放宽 ACP 策略或修改这些断言。

在已安装项目依赖、具备 Swift SDK 和图形会话的 Mac 上，从仓库根目录复验核心路径。以下命令不申请系统权限、不使用真实供应商；独立 M0 探针要求 macOS 14.4+，不同于产品助手的最低版本。

```sh
node --test scripts/build-kundive-helper.test.cjs scripts/after-pack.test.cjs scripts/linux-desktop-identity.test.cjs \
  scripts/packaged-office-dependencies.test.cjs scripts/packaged-file-filters.test.cjs scripts/update-manifest-channel.test.cjs
node scripts/smoke-kundive-speech.cjs
./node_modules/.bin/vitest run --maxWorkers=3 src/main/kundive src/renderer/src/kundive \
  src/main/remote-desktop/input-arbiter.test.ts src/main/computer-use/computer-use-bridge-service.test.ts \
  src/main/remote-desktop/session-service.test.ts src/preload/kundive.test.ts \
  src/renderer/src/components/settings-section-lab-kundive.test.ts src/shared/app-settings.write-lab.test.ts
(cd kun && node ./scripts/run-tests.mjs --maxWorkers=2 src/server/routes/kundive-step.test.ts \
  src/server/routes/model-utility.test.ts src/adapters/model/compat-model-client.dispatch-failure.test.ts \
  src/adapters/model/gmail-gemini-dispatch.test.ts src/adapters/model/multi-provider-dispatch-authority.test.ts)
mkdir -p .cache/kundive-qa
xcrun swiftc -parse-as-library -D KUNDIVE_SELF_TEST native/kundive/product/*.swift -o .cache/kundive-qa/self-test
.cache/kundive-qa/self-test
./node_modules/.bin/electron-vite build --outDir "$PWD/.cache/kundive-qa/app/out"
node scripts/smoke-kundive-panel.cjs "$PWD/.cache/kundive-qa/app/out" --background
node scripts/smoke-kundive-m0.cjs
```

[语音预检脚本](../scripts/smoke-kundive-speech.cjs) 通过 LaunchServices 分别启动临时开发版和按打包目录组织的临时签名应用，核对两项用途说明、中文语言支持和预检前后的授权状态。面板冒烟使用模拟语音结果，前台检查临时文字与最终草稿，后台检查拒绝收音。锁屏时无法覆盖前台分支。自动化检查不录音、不申请权限、不操作真实窗口。

安装包的语音验收应先用没有敏感内容的短句检查首次授权、拒绝与重新授权、中文修订、重录取消和失焦，再用已确认的规划连接验证演练。普通听写核对临时文字未提交、最终指令只提交一次。Drive 在规划中插话、待审批时改口、发声过程中暂停，核对旧回复、旧批准与超时结果均不会触发写入。

**发布前必须另验**：在用户明确授权的测试 Mac 上，用正式签名、安装的 arm64 / x64 Kun.app 和随包助手核对系统权限归属、首次拒绝、授权、撤回和重启；仅对专用测试文稿验证跨进程标注、遮挡、双屏缩放、人工接管、双 Esc、失联与不重复写入。测试真实转写或模型需另行确认接收方。执行用例「把标题改为周报，先别保存」只应修改已批准的标题，不回车、不保存、不切换窗口。未通过前维持只读，实验室开关、模型指令及运行时参数都不能自行解锁。
