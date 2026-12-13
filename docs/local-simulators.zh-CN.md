# Kun 本地模拟器：调研、决策与验收

调研时间：2026-12-12。范围：桌面 Code 工作台操作本机模拟设备，不是 Kun 手机客户端、真机投屏或浏览器的移动视口模拟。

## 1. Claude Code Desktop 实际提供什么

**有公开依据的是 iOS，不是两个平台对称的内置面板。** [Desktop 功能参考](https://code.claude.com/docs/en/desktop)把 iOS Simulator、Browser 和 Computer Use 列作不同能力。[iOS 专页](https://code.claude.com/docs/en/desktop-ios-simulator)明确了以下产品约束：

- 桌面版 v1.24012.0 起，macOS 本地会话，公开测试；需要完整 Xcode 和 iOS runtime，使用 `xcode-select` 选择的版本。文档推荐 Xcode 26.x/27。不是 SSH、云端、物理 iPhone 或 iPad。当前文档列出 Pro、Max、Ultra、Team、Enterprise，排除启用 HIPAA 配置的企业和第三方模型提供方。
- Code 中打开项目，请求运行或测试。Claude 可构建、安装、启动、读取界面并操作。默认优先已启动设备，可指名；面板跟随实际目标。检测到 iOS 工作或已有连接时，也可从标题栏进入，手选设备，关闭状态会启动；缺工具链时有设置引导。
- 首次由 Claude 使用前按设备授权，拒绝不代为启动。用户可只授权自己操作。Claude 的设备截图会发往 Anthropic；构建（会执行项目脚本）、安装并启动、打开 URL 仍遵守会话权限。`disableMobileSimulatorTools` 关掉模型工具但保留手动操作，`requireCoworkFullVmSandbox` 连面板也禁用。**不是**给整个桌面授权：专用面板不依赖 macOS 辅助功能或屏幕录制。CLI 的 [Computer Use 路线](https://code.claude.com/docs/en/computer-use#test-a-simulator-flow) 不同。
- 用户与模型看同一设备，模型操作时有占用提示。支持点击、滑动、按键、旋转、保存截屏/录像、切换设备、调整画质和帧率。最小化/关面板不等于断开，断开不等于关机。Claude 对自行启动且不再使用的设备在退出、归档或断开 10 分钟后回收，不自动关掉外部启动的设备。并行会话可能复用设备。

**实现证据的边界**：官方确认直接驱动 Apple 模拟器，提到 `xcodebuild`、`xcode-select -p`、`xcodebuild -downloadPlatform iOS`。某版本的[用户诊断日志 #103525](https://github.com/anthropics/claude-code/issues/103525) 提到 `claude-ios-sim` 辅助进程、按 UDID 取流、H.264 和 VideoToolbox 像素转换，还报告过静止画面持续编码的负荷。这支持“桌面协调、专用原生辅助进程、渲染面板”的推断，不足以确定当前帧率、私有 API、IPC 协议或每步调用的命令。没有证据证明 Claude 内置 AXe、idb、Appium 或某个 MCP。未在本机标准应用目录找到 Claude.app，没有声称实测其二进制。

**Android**：官方 Desktop 参考和 [文档检索](https://code.claude.com/docs/.well-known/search?q=Android%20Emulator%20pane)未给出等价功能；[请求 #102400](https://github.com/anthropics/claude-code/issues/102400) 和 [#114285](https://github.com/anthropics/claude-code/issues/114285) 在核查时仍开放。用户提到从 Bash 使用 ADB、也可接外部 MCP；其中用 EmulatorController gRPC 嵌入画面是建议，不是已发布实现。不能据此排除灰度版本，也不能把原生 Android 面板列为 Claude 既有能力。

## 2. 工具链与可复现路径

下列是**可用于 Kun 的命令**，并非 Claude 内部调用记录。始终以所选设备为目标，不用 `booted`、默认设备或第一个在线序列号。首次配置交给用户，不自动安装依赖、下载镜像、修改系统开发目录或申请全屏控制。

| 环节 | iOS | Android |
| --- | --- | --- |
| 环境 | 仅 macOS；[完整 Xcode](https://developer.apple.com/documentation/xcode/xcode-command-line-tool-reference)，完成首次许可及组件安装，`xcode-select -p`、`xcrun --find simctl`；在 Xcode 安装 runtime、创建设备。Kun 的交互后端另需 [AXe](https://github.com/cameroncooke/AXe)（本机核对版本 2.0.4，`brew install cameroncooke/axe/axe`，外置 GPLv3 工具，不随包分发）。 | macOS、Windows、Linux 的 Android SDK，含 Emulator、Platform-Tools、匹配 CPU 的系统镜像以及 Device Manager 创建的 AVD。建议设置 `ANDROID_HOME`，GUI 不一定继承终端 PATH。检查 [虚拟化加速](https://developer.android.com/studio/run/emulator-acceleration)：Hypervisor.framework、WHPX 或 KVM 及相应权限。 |
| 发现与启动 | `xcrun simctl list devices available --json` 按 iOS runtime 和 UDID 筛选；未启动时用 `xcrun simctl bootstatus <UDID> -b` 启动并等待就绪；`-b` 也能处理 Xcode 同时启动的情况，无须先单独调用 `boot`。 | [SDK 启动文档](https://developer.android.com/studio/run/emulator-commandline)：`emulator -list-avds`，按需 `emulator -avd <name>`。官方已推荐新版 `android emulator`；成熟 SDK 仍可用旧入口，后续按可用版本迁移。 |
| 连接 | AXe 按 `--udid` 取流，不依赖 Simulator.app 窗口焦点。`axe stream-video --format raw` 是长度前缀的 JPEG；`axe --output json displays` 给出逻辑点，不能直接拿截图像素点击。 | [ADB](https://developer.android.com/tools/adb) 首次运行可能启动共享本地服务（默认 5037）。`adb devices -l` → `adb -s <emulator-N> emu avd name` → `shell getprop sys.boot_completed`。须核对 AVD 名和实例，`device` 不保证 Android 已就绪；不要求给真机开 USB 调试。 |
| 查看、控制 | `axe tap`、`swipe`、`type`、`button` 指向同一 UDID；`simctl io <UDID> screenshot` 只能截图，不能替代手势输入。 | `adb -s <serial> exec-out screencap -p`，根据画面尺寸换算 `shell input tap/swipe/keyevent/text`。`adb shell` 仍会在设备端解析命令，文本不能无条件透传。 |
| 运行项目（独立审批，非首期面板动作） | 选择 scheme 和 `-destination 'platform=iOS Simulator,id=<UDID>'` 用 `xcodebuild` 构建模拟器产物，再 `xcrun simctl install <UDID> <app>`、`xcrun simctl launch <UDID> <bundle-id>`。 | 按项目用 Gradle 构建调试 APK，`adb -s <serial> install -r <apk>`，`adb -s <serial> shell am start -n <package/activity>`。项目脚本和安装包均是可执行内容。 |

## 3. Kun 决策

现有 `src/main/remote-simulator` 由 Mobile Link 的 direct/relay 使用，包含 Xcode 后端、AXe 流、帧上限、跨连接设备独占。`@kun/remote-protocol` 固定 iOS UDID 和按键，不用虚构远程身份或给 AVD 伪造 UDID。工作台使用独立的窄 IPC，沿用设备租约和图像处理；不把本机接口加入 Remote allowlist。通用 workbench 信任检查还允许辅助窗口及远程代理，因此本机控制需额外检查主窗口实例、当前顶层文档及会话有效性。

成本为单名熟悉 Kun 的工程师的粗估（人日，含基本测试，不含发布签名、设备矩阵、组织审查），不是已投入工时：

| 方案 | 增量成本 | 优点 | 主要风险与取舍 |
| --- | ---: | --- | --- |
| Shell / 外置 mobile MCP | 1–3 | 最快让 agent 调命令 | 无内嵌共享画面；命令、跨设备权限及第三方依赖分散。只作补充。 |
| **工作台 + 复用 AXe + Android SDK/ADB** | **5–10** | 不接管桌面，覆盖手动端到端链路，沿用 Kun 面板与附件 | AXe/Xcode 版本耦合，ADB 拉帧较慢；设备选择、断开、文本输入、背压需测试。推荐首期。 |
| 捕获 Simulator/Emulator 窗口 + 系统级鼠标 | 4–8 | 可沿用部分桌面控制能力 | 依赖录屏、辅助功能、焦点和遮挡，可能误触其他窗口；不作默认回退。 |
| 原生编码辅助进程 + Android 鉴权 gRPC | 15–30+ | 低时延、可调码率与更多事件 | Xcode 兼容性、签名、视频解码、gRPC 鉴权与版本差异；先有性能数据再选。 |

### 分期与验收门槛

1. **本地手动闭环**：Code 右侧入口，选择平台和已有设备、启动或连接、查看、点击/滑动、按键和受限文本，明确操作才附图到草稿。切换/隐藏释放控制，关闭只断流，不关机、不清数据、不停止共享 ADB。这比 Claude 的跨面板持久连接更保守。错误要能区分缺依赖、无设备、忙、已断连。不能控制真机或接收自由命令。
2. **受监督 Agent（另估 6–12 人日）**：参考 `kun/src/adapters/tool/browser-use-tool-provider.ts` 和 `src/main/browser-use/browser-use-bridge-service.ts` 的本机、活跃 thread/turn、签名授权、防重放和限额。仅授权特定连接和设备，可撤销，模型读图前提示外发；显示使用中及人工接管，构建、安装/启动、URL 另审。验证拒绝不启动、过期不发送、跨会话隔离和接管后旧动作失效。不能把普通网页、IM 或 SSH 连接直接提升为本机工具。
3. **体验和兼容**：测首帧、输入到画面 p95、静置 CPU、后台零拉帧；视结果升级编码或鉴权流。再评估旋转、录像、自动检测项目、并行设备和仅回收已证明归属的实例。补齐 Windows/Linux、不同 Xcode/SDK 的打包应用验收后才宣告跨平台等价。

## 4. Kun 首期实现与实测

**入口**：桌面版 Code 工作台 → 右侧工具栏「模拟器」→ 选择 iOS / Android 与已有设备 →「启动并连接」或「连接」。点按或拖动画面，使用下方系统按键和受限文本输入。需要让模型看某一帧时，在支持图片且允许附件的会话中点「将截图附加到草稿」，检查后自行发送。连接本身不向模型传图，也不自动构建或安装项目。切换工作区、线程、面板或隐藏窗口后要重新连接。

- `LocalSimulatorPanel.tsx` 通过 preload 的 `localSimulator` 接口调用 `src/main/local-simulator/register.ts`，只有 `list/start/frame/input/stop` 五种操作。`session.ts` 对参数、会话 UUID、单调输入序号和存活窗口做检查；同一时刻至多一个本地视图、一个在途帧请求和一个在途输入。关闭视图同步撤销权限，30 秒无成功取帧也会释放连接。首次开机可以等待 5 分钟，期间允许取消等待，已启动的设备不会因此被关闭。
- iOS 复用 `remote-simulator` 的 AXe 捕获和设备独占机制。使用 AXe 2 的屏幕 ID 和 UUID 绑定手势，开机后若遇 `Display info read timed out`，只重试一次只读显示信息查询，绝不重发手势。Android 按 AVD 名、模拟器序列号与 ADB transport ID 交叉确认；设备侧输入和截屏使用本地 ADB **指定 transport**，不向默认设备发命令。只重试开机期间已启动或已绑定设备的只读超时，实例变化时断开。只在本地 ADB 未监听时按需启动服务。
- 两端的 IPC 均为限长 JPEG，渲染端每次等上一帧完成再拉取，iOS 上限约 6 帧/秒、Android 约 2 帧/秒，非实测帧率。Android 仍可能出现原生 Emulator 窗口。首期不提供模型直接控制、自动安装、录屏或旋转。

### 可复现验证

在已有开发依赖的仓库根目录执行；使用本地工具链，不会安装系统镜像。后两条会分别创建并清理一次性设备，需留足磁盘空间，运行时保持测试窗口可见。Android 测试夹具针对 Apple Silicon 上的 `system-images/android-36/google_apis/arm64-v8a`；这不是产品对 Android 系统版本的要求。

```sh
node_modules/.bin/electron ./scripts/smoke-local-simulator.cjs           # 枚举和窗口隔离，不开机
node_modules/.bin/electron ./scripts/smoke-local-simulator.cjs --ios
node_modules/.bin/electron ./scripts/smoke-local-simulator.cjs --android
```

macOS arm64、Electron 45.6.1 下，两条设备测试均通过了沙箱 preload、真实主进程 IPC、冷启动、JPEG 首帧、Home、点按、滑动、断开后拒绝旧请求、重新连接及隐藏窗口撤权。辅助窗口请求被拒绝是预期断言。一次成功样本：iOS 26.5（iPhone SE 第三代）约 81 秒就绪，375×667；Android API 36 约 38 秒就绪，480×854。这些是单次功能验证，不是性能承诺。设备测试确认输入命令返回成功及后续可取帧，不断言具体应用页面的视觉变化。

React 交互、草稿回调、设备选择、输入限制、权限撤销与超时重试另有 Vitest 覆盖。Electron 测试使用独立的受信测试页面，不代表已走过完整打包工作台；真实项目安装、最终聊天发送、Windows/Linux 和不同 SDK 组合仍待验证。

### 后续验收清单

- 没有平台依赖、没有可用镜像和有多个设备分别测试；拒绝任意设备标识、真机、离线设备、越界坐标、非法文本及过期操作。
- 在独立测试设备上，从桌面入口分别验证冷启动、附加、首帧、点击/滑动、按键、草稿附图和重新连接；截屏不可自动发送给模型。核查切换会话、最小化、重载、崩溃与退出后的拉帧/子进程状态。
- 已有远程 iOS 控制租约时本地应拒绝抢占；断开后可重新取得。测试只用隔离设备；不删除、清空或关闭用户的已有设备。
