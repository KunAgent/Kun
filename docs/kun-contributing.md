# Kun 运行时贡献指南

Kun 通过端口连接模型、工具、时钟和存储。内存适配器适合验证回合和事件的顺序。涉及持久化
恢复或兼容性的行为，可以在临时数据目录中跑同一套 HTTP/SSE 入口，以覆盖真实的读取和重放。
[运行时架构](./kun-architecture.md) · [HTTP 测试](../kun/tests/http-server.test.ts) · [事件记录测试](../kun/tests/runtime-event-recorder.test.ts)

外部协议的字段与类型由 schema 一起维护。桌面入口通过共享契约连接 Renderer、preload 和 Main。
运行时配置会从用户的持久设置投影出当前可运行的配置。设置中保留待用户修复的信息，便于恢复
失效连接或模型引用。
[协议定义](../kun/src/contracts/) · [路由投影测试](../src/main/runtime/kun-runtime-model-config.route-pools.test.ts)

本地开发与发布入口见下列资料。[开发环境](./DEVELOPMENT.zh-CN.md) · [贡献流程](./CONTRIBUTING.zh-CN.md) · [运行时 CLI](../kun/README.zh-CN.md) · [独立 npm 分发](./kun-standalone-npm.md)
