# KunDive 在 Windows 上的语音操控

Windows 10/11 桌面客户端和 [macOS 客户端](kundive-macos-plan.md) 共用 Drive 的断句、改口、暂停、规划和单步批准逻辑。**常规构建开放指引和演练**。实际输入有独立的 Windows 验收开关。Linux 和远程 Web 不提供本机入口。

## 使用

1. 打开「设置 → 实验室 → 操控电脑 → KunDive」，选择模型。打开侧栏的 KunDive 悬浮窗。
2. 系统听写使用本机已安装的桌面语音识别引擎。选好语言后点击麦克风，文字会显示在面板里，结束后可以修改。未找到可用语言时，检查 Windows 语言选项里的语音识别组件，以及隐私设置是否允许桌面应用访问麦克风。重新打开面板会重新检测。可以继续打字，也可以主动切到已配置的转写服务使用单次转写。
3. 要让模型处理所选窗口，请选好目标窗口和模式，检查访问状态，勾选需要分享的控件摘要或单窗图像。视觉模型才能使用图像。输入框为空时，「说完发送」处理单条指令。「持续操控」会在当前授权范围内保持听写，使用该功能时需关闭附带上一条回复的选项。
4. 说「把标题改成周报」，再说「不对，改成月报」。检测到你再次开口时会暂停旧任务，改口后重新观察目标。稳定短句可提前交给规划模型。说「暂停」保留收音，说「继续」重新检查目标。键鼠接管后必须点击面板按钮恢复。语音不能替代写入批准。
5. 说「停止」、点击停止或在面板中一秒内连按两次 Esc 可以结束。面板失焦、隐藏、锁屏或休眠也会停止。单段最多 45 秒，静音 90 秒或会话达到 5 分钟会退出。按住说话的面板快捷键可设置为 Ctrl+Shift 加字母。

## Windows 实现与参考

- [Airglide 的 Windows 语音后端](https://github.com/castor639/airglide/blob/6f4d35b336a0e71707e3e335dca7c6b1edd54aac/Windows/Speech.cs#L206-L239) 和[连续语音循环](https://github.com/castor639/airglide/blob/6f4d35b336a0e71707e3e335dca7c6b1edd54aac/Windows/Core/VoiceLoop.cs) 展示了使用桌面听写事件驱动交互的方案。Kun 的 NSIS 安装不提供 [WinRT 语音识别要求的 MSIX 包标识](https://learn.microsoft.com/en-us/windows/apps/develop/input/speech-recognition)。[SpeechHost](../native/kundive/windows/SpeechHost.cs) 采用 .NET Framework 4.8 的 [SpeechRecognitionEngine](https://learn.microsoft.com/en-us/dotnet/api/system.speech.recognition.speechrecognitionengine?view=netframework-4.8.1) 和 DictationGrammar。可选语言取决于 Windows 实际提供的 SAPI 引擎。系统快捷键 Win+H 能工作也不保证已安装相应的桌面引擎。
- `--speech-status` 只列举语言。单次听写和 Drive 分别使用 `--dictate` 和 `--drive`。主进程检查麦克风访问状态，助手准备识别器后等待前台确认，收到 `start` 才连接默认麦克风。[SpeechStream](../native/kundive/windows/SpeechStream.cs) 把发声、临时文字、整段结果及音量映射到现有协议。原始音频不通过规划接口发送。若识别器事件重叠到无法可靠区分片段，助手停止本轮，避免执行错误文字。
- [Freefall 的 Windows UIA 处理](https://github.com/walidboulanouar/freefall/blob/67d375713405aab12cea4bc5eadab121d822af71/clients/windows/src/uia.rs#L97-L115) 提供了密码字段和可访问性属性筛选的参考。Kun 的 [窗口授权](../native/kundive/windows/DesktopWindow.cs) 核对进程、启动时间、窗口句柄、标题、几何位置和 DPI，排除其他用户、提权应用和敏感窗口。[控件扫描](../native/kundive/windows/Controls.cs) 只向模型提供有限的控件描述，遇到密码控件或无法确认的目标会拒绝。每步仅允许已标注的目标，批准后重新检查并核验结果。实际文本替换会覆盖目标输入框的内容。
- [单窗捕获](../native/kundive/windows/WindowCapture.cs) 使用 [PrintWindow](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-printwindow)。窗口拒绝绘制或产生空白图时停止，不回退到整桌面。发送前用已打包的英文 Tesseract 进行[本地检查](../src/main/kundive/windows-image.ts)。OCR 对中文、图标和特殊界面可能误判、漏判。不要分享敏感窗口。遇到不可用图像时可只分享已脱敏控件。
- [Takeover](../native/kundive/windows/Takeover.cs) 仅在已批准的操作期间检查用户输入时间戳和 Esc 状态，不记录键盘内容。会话不确定、桌面切换或结果未知时停止。输入时间戳和按键采样受系统计时粒度影响。实际使用前仍需实机验收。
- [原生入口](../native/kundive/windows/Program.cs) 采用当前用户权限，独立监视 Electron 父进程、管道关闭和命令心跳。工作台与面板均使用独立受限的 preload，远程调用无法进入此接口。

## 构建与实机验证

构建机需要 .NET SDK 和 NuGet 中的 .NET Framework 4.8 引用程序集。开发启动和打包前的脚本负责构建。安装包内只带受管的 `resources/native/kundive-helper.exe`，用户电脑需要 .NET Framework 4.8 或更新的兼容运行时。Windows 的实际输入开关与 macOS 分开，普通构建不会因为 macOS 验收通过而打开。

```powershell
node scripts/build-kundive-helper.cjs
node --test scripts/build-kundive-helper.test.cjs
node scripts/smoke-kundive-windows.cjs --require-interactive
```

[Windows 应用测试](../scripts/smoke-kundive-windows.cjs) 在隔离的 Electron 目录下验证打包路径、专用 preload、原生握手、权限预检与父进程退出。系统语音测试仅用内存中合成的 WAV，窗口测试只访问自建窗口。缺少可配对的语音或交互桌面时相应项目标记为跳过，严格模式要求窗口测试通过。详见 [Windows 工作流](../.github/workflows/kundive-windows.yml)。

这些检查不授予权限、不使用真实麦克风，也不替代发行安装包上对真人听写、键鼠接管、双 Esc 和外部窗口操作的验收。实际输入仅在构建主程序及助手时均设置 `KUN_BUILD_KUNDIVE_WINDOWS=accepted` 的已打包版本中提供，仍需满足本机策略、窗口授权和逐步批准。
