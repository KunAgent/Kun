# 第三方 Agent：Kun 接入层性能与回归验证

在 `kun/` 下执行 `node scripts/third-party-agent-benchmark.mjs`。只用本地内存流、固定消息和模拟写入回调，不启动 Agent，不读取会话或调用模型。跨版本比较时，把同一份脚本放到两个可信工作区的 `kun/scripts/` 下，用相同 Node 和依赖分别运行。

## 怎样看结果

- **首段交付**：从接入层收到一条 `你好` 增量，到第一次调用写入回调。每次使用新消息，断言只交付一次、文本和偏移一致。首段允许合并同一事件循环内的碎片，后续仍按原时间和字节上限合并。
- **大消息解析**：将一条 1,048,630 字节的中文 JSON 消息按 8 KiB 分片送入内存流，测量写入到解析分发的耗时。计时后检查只收到一条、内容完全一致。原生 JSONL 与 ACP 使用不同的协议处理器。

一次修改前工作区快照与修改后工作区的离线对照（macOS arm64、Node 25.2.1，分别预热 3 次、采样 11 次，单位为毫秒，取中位数）：

| 测量项 | 修改前 | 修改后 |
| --- | ---: | ---: |
| 原生会话 / ACP 首段交付 | 41.192 | 1.565 |
| Claude Agent SDK 首段交付 | 41.144 | 1.762 |
| 原生 JSONL 大消息解析 | 40.885 | 9.006 |
| ACP 大消息解析 | 21.606 | 8.482 |

这些测量不包含子进程启动、网络、推理、数据库写入和桌面绘制。不同轮次会受调度和垃圾回收影响，不能把单次毫秒数作为 CI 门槛，也不能用它推断模型首字或任务完成时间。

## 离线行为回归

安装项目依赖后，在 `kun/` 下用 Bash 执行：

```bash
KUN_DEVIN_LIVE_SMOKE=0 node_modules/.bin/vitest run \
  src/runtime/{acp,agent-sdk,codex,cursor,pi,antigravity}/*test.ts \
  src/session/*test.ts \
  src/harness/{cursor-subscription-catalog,{acp,codex,agent-sdk,antigravity,pi}-model-probe}.test.ts \
  src/server/routes/harnesses*test.ts
```

- 流式写入：首段先发，后续保持顺序和大小上限；确认或提问前先写完已有解释，取消后不补发交互请求。
- 协议：覆盖跨分片 UTF-8、CRLF、超限消息、异常断流及 Antigravity CLI 末行没有换行符的情况。
- 共享连接：本地 ACP 测试子进程同时服务两个会话，其中一个发送错误消息或忽略取消。检查故障回合独立结束，另一个会话继续输出，旧连接的故障不会关闭替换连接。
- 模型列表：覆盖并发打开、单个调用方断开、刷新和迟到返回。Pi 与 Cursor 在相同查询条件下复用正在进行的查询；刷新前的结果不得覆盖新目录。

## P0–P3：如何判断第三方会话能否继续

- **并发隔离**：客户端回调按连接区分。同名会话、审批 ID 及延迟退出的旧进程不能影响另一连接。验证时同时启动两个本地 ACP 测试进程，让其中一个中断，再检查另一个仍可输出和完成审批。
- **历史中心**：选择来源后再发现历史。Pi、OMP、Gemini CLI、Qwen Code、Cursor CLI 和 Copilot 的本地记录只按已识别格式提取文本；导入摘要不是恢复 CLI 内部状态。Codex 和 Claude 的本地历史沿用专用入口。
- **原生续接**：仅从已连接且支持列出和加载会话的 ACP 端发现。限同项目、同账号、同 Agent、单根目录、原生登录的新空会话。列表键有效期 10 分钟，选择保留 1 小时，重启后需重选。同一运行时下的兄弟连接去重并排除已占用的会话，不构成外部 CLI 的跨进程文件锁。
- **终端**：已完成且绑定仍匹配的原生会话可按支持情况生成续接命令。预填或复制不等于执行。不要在两个客户端同时写同一会话。没有可信标识、命令不支持或记录不完整时，不拼接任意命令。
- **交互与恢复**：Claude Code 的运行中补充输入按顺序发送并跟踪确认，Cursor CLI 只在对应适配器解释其模型参数。遇到额度、断流或重启时检查最近一轮是否可恢复；继续操作是新指令，要求先核对现状，不重放原始工具调用和审批。跨 Agent 交接受目标上下文预算限制，不会转移原生登录状态。
- **目录与协议**：Agent 中心按目录提供的分发方式准备接入；二进制需要校验值。Gemini CLI、Qwen Code、Kiro CLI 和 Muse Code 仍依赖本机版本与登录，Muse 使用实验性 ACP。v2 为预览兼容层，按协商结果工作；测试时要区分 prompt 确认和对应 session 的 idle，不能用确认时间作为任务结束时间。
- **轨迹诊断**：对照启动、首段文本、工具等待、总耗时及恢复事件。阶段可能重叠，不应直接相加；缺失数据不是 0，首段文本耗时不是纯模型推理耗时。

从仓库根目录复查关键边界（不需要真实账号或付费推理）：

```bash
KUN_BENCH=1 node_modules/.bin/vitest run src/renderer/src/history-reference/ \
  src/renderer/src/components/{ade/AcpRegistryDialog,chat/AgentRecoveryNotice,trajectory/AgentPerformancePanel}.test.ts
(cd kun && KUN_BENCH=1 KUN_DEVIN_LIVE_SMOKE=0 node_modules/.bin/vitest run \
  src/runtime/{acp,agent-sdk,cursor,codex,pi}/ src/history/ src/handoff/ src/acp-registry/ \
  src/services/{agent-chat-recovery,trajectory-agent-performance}.test.ts \
  src/server/routes/register-{agent-history,acp-registry}-routes.test.ts)
```
