# Kun 运行时架构

Electron 工作台、TUI 和外部客户端共享 Kun 的 HTTP/SSE 协议。桌面端通过 preload 和主进程连接
`kun serve`，因此界面升级与运行时协议的演进可以分别验证。外部 Agent 通过 Kun 的
`DelegatedTurnRuntime` 接口接入同一个运行时。
[桌面传输](../src/main/runtime/kun-adapter.ts) · [运行时装配](../kun/src/server/runtime-factory.ts) · [Harness 接口](../kun/src/runtime/delegated-turn-runtime.ts)

## 进程与数据所有权

同一规范化数据目录由单个 Service Manager 持有写入权，避免两个应用会话同时修改历史和设置。
关闭时应用先停止接纳新工作，再关闭使用数据的进程，最后关闭持有写入权的 Manager。
附着模式由原所有者继续管理服务生命周期。
[桌面进程组测试](../src/main/runtime/desktop-process-stack.test.ts) · [所有权测试](../kun/src/manager/app-session-reservation.test.ts) · [TUI](./kun-tui.md)

## 缓存与能力边界

客户端共用稳定的模型前缀。发起端和当前工作区作为回合的动态上下文，工具在发现和执行时依据
回合来源校验能力。这样可以复用缓存，同时保留各客户端实际支持的交互边界。
[提示词测试](../kun/src/prompt/kun-system-prompt.test.ts) · [缓存命中优化](./kun-cache-optimization.md)

## 窗口式上下文（实验性）

启用 `agents.kun.contextCompaction.windowModeEnabled` 后，模型可以切换当前上下文窗口，并按需
检索持久化历史。默认策略是摘要压缩。
[配置](./KUN_CONFIG.md) · [模式实现](../kun/src/loop/context-window-mode.ts)

## 相关设计

[Graph 编排](./graph-mode.md) · [Agent 名册与派发](./agent-roster-dispatch-ladder.zh-CN.md) · [扩展架构](./extensions/architecture.md) · [独立 npm 分发](./kun-standalone-npm.md)
