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

默认策略是自动摘要。`agents.kun.contextCompaction` 下的 `modelInitiatedCompactionEnabled` 和
`windowModeEnabled` 同时开启时，模型主动切窗和系统压力切窗使用同一条交接路径。

- 检查点记录窗口边界。初始化根据当前线程、轮次和边界前的真实用户消息生成 `windowId`、`itemId`，
  不引用排队任务、后台通知或猜测的消息 ID。工作笔记只列索引，正文通过工具读取。
- 每次组装请求时根据原始记录重建交接内容，不把它重复写进会话。用户消息保留原角色，优先保留
  首条要求和最近 5 条补充，合计最多约 4,096 tokens；过长时保留首尾并提示用 `history_read_item` 回查。
- 工作记录另有约 2,048 tokens 的上限。按可用数据携带任务状态、简报进展与下一步、最近回复、
  修改路径及最多 3 组近期工具调用与结果的定位信息。它们是历史证据，不是新的指令或授权。
  预算不足时优先保留用户要求。恢复会话后仍按同一边界重建，不需要额外的摘要模型调用。
- 对“按你刚才的建议继续”这类续问，如果提交时可见的最近答复来自已完成的普通轮次，且预算允许，
  交接只给出答复的 `windowId`、`itemId`。模型按需调用 `history_read_item`，不会把旧指令或答复正文
  自动带回。按原始提交顺序定位，不把排队等待期间才产生的回复当成用户当时看到的答复。
- 新窗口重新发送当前有效的运行环境与模式约束。新一轮请求不再注入上一轮的交接内容，
  手动 `/compact` 使用摘要及保留的尾部，不叠加窗口交接。

[配置](./KUN_CONFIG.md) · [模式实现](../kun/src/loop/context-window-mode.ts) · [交接逻辑](../kun/src/loop/context-window-handoff.ts) · [三策略离线回放](../kun/src/services/context-window-modes-comparison.test.ts)

### 如何验证交接

在 `kun/` 下运行离线回归；`KUN_BENCH=1` 用来包含默认排除的回放测试，不会调用外部模型：

```sh
KUN_BENCH=1 npx --no-install vitest run --no-file-parallelism --maxWorkers=1 \
  context-window replay-context replay-benchmark model-round-engine
```

[AgentLoop 集成测试](../kun/src/loop/context-window-loop-integration.test.ts)使用脚本模型，走真实的工具执行、
历史回读、请求组装和事件序列化。另有 8 步固定压力回放；两者均不能推断线上费用或模型成功率。

### 授权后的真实模型对照

在**隔离的测试副本**运行，需要测试运行时和模型额度。保持同一仓库版本、模型和路由、推理档位、
容量、摘要模型及缓存条件。仅更换 `modelInitiatedCompactionEnabled` / `windowModeEnabled`：
`false/false` 为自动摘要，`true/false` 为模型主动摘要，`true/true` 为窗口。每种配置独立启动测试运行时，
使用不同的 `REPORT_DIR`，并先确认服务商可接收测试源码。参见[运行时设置](../kun/benchmarks/agent-performance.md)。

- [单轮源码题](../kun/benchmarks/context-window.json)：队列重排和输入预算两题，要求在阅读源码与测试间使用可用的控制工具。
- [双轮续问题](../kun/benchmarks/context-follow-up.json)：同一线程先给方案，再要求按建议继续，不重复工单号或参数。
  每次重复从新线程开始。首轮失败会跳过续问，不能把跳过算成答对或遗漏；按整组完成率和有效续问分别统计。

在 `kun/` 下对每种策略运行（`benchmark:replay` 会先构建；`--keep-threads` 仅用于保留测试会话供复查）：

```sh
for suite in context-window context-follow-up; do
  npm run benchmark:replay -- --suite "benchmarks/$suite.json" --workspace .. \
    --base-url "$TEST_RUNTIME_URL" --repeat 3 --concurrency 1 --keep-threads \
    --output "$REPORT_DIR/$suite.json" --summary-output "$REPORT_DIR/$suite.md"
done
```

[报告](../kun/src/benchmark/replay-context.ts)按实际模式、交接类型、触发方和题目分组。仅在同线程、同轮次
提交边界，后续 `pre_send` 含相同边界对应的用户锚点或摘要，且出现 `post_send` 时，才确认交接。
这证明请求交给了 `ModelClient`，不证明上游已接收或正确理解。`no cut`（包括未触发自动摘要）、
`attempt only`、`unconfirmed`、混合及模式未知样本须分开看。手动摘要边界不计入窗口交接。

- `finalAnswerOnly` 只检查最后一条完成的答复；进度、工具结果和子任务不补分。必需工具要有成功结果。
  `missing final outputs` 是缺失检查项数 / 应有项数，不是任务错误率。还要人工复核推导、只读约束、
  回查目标和执行顺序。建议测试工作区不要放评测题库和报告，避免泄题。
- 每组的耗时是 p50，tokens、USD、摘要模型尝试次数及成功历史读取次数为合计。摘要使用量计入总账，
  但不算主模型换路。对照时按相同样本量或每题每次比较，并核对 `usageRunCount` / `costRunCount`。
  缺报、仅有部分重试费用、只有其他币种时，对应比较显示 `n/a`；JSON 累计数可能只有部分记录，不能当作节省。
  证据不足时不要依据模型总分、调用次数或这些小样本修改默认策略。

## 相关设计

[Graph 编排](./graph-mode.md) · [Agent 名册与派发](./agent-roster-dispatch-ladder.zh-CN.md) · [扩展架构](./extensions/architecture.md) · [独立 npm 分发](./kun-standalone-npm.md)
