# Kun Agent · 只读 Code Mode MVP

**状态：已内置，默认可用，按需调用，以下为原始设计目标，并非全部已交付。** 基于工作区 `59efc0f08` 附近的源码；链接指向本次核对的位置，合并时以符号为准。开关入口：设置 → 实验室 → 只读 Code Mode。

**决策：新增一个普通工具 `code_mode({ code })`，而非一种会话模式。** 模型写一段 JavaScript，QuickJS 在一次性 Worker 中做循环、分组和过滤，只有 Kun 宿主能读取文件。一次运行对应一个外层工具调用及一个最终结果，内部读取不成为对话消息。原生四个工具继续可用。

**首个验收任务**：对 `packages/*/package.json` 按 `engines.node` 分组。一次 `glob` 加五次 `read`，应得到四个包要求 `>=20`、一个要求 `>=22.19.0`，并能定位来源。将其中一个文件改为不可读时，不能悄悄返回“其余四个就是全部”。

## 1. 范围与取舍

| 决策 | 第一阶段 |
|---|---|
| 开关 | `lab.codeMode.enabled`，缺省为 `true`，旧配置若已保存 `false` 则保留关闭。设置 → 实验室保留开关，不新增工作台入口。关闭时不增加工具 schema、提示词或 Worker 开销。 |
| 入口 | 仅原生 Kun、桌面前台、主 Agent、普通代码会话、`direct`、支持工具调用的模型。保留现有 Fast Context 首查规则，随后才建议用本工具做批量分析。单文件、一次搜索仍优先直调。 |
| 最小能力 | 只投影当步允许的 `builtin` 下的 `read / grep / glob / ls`，没有通用 `call(name, args)`。仅主工作区的普通文本和目录，禁止跨根、附件、运行时缓存和外部数据。 |
| 不开放 | `bash`、写入、删除、网络、浏览器、MCP（包括只读声明）、扩展、Git、LSP、Artifact 读取、子 Agent、递归 Code Mode、持久 VM。无自动重试、自动放权、自动改走 Bash。 |
| 暂不接入 | Plan、Design、Graph、ADE/托管 Worker、Room、IM、后台/定时、Fast Context 子任务、带扩展调用预算或活动 Goal 的回合、受限邮件/附件会话、强制工具步骤与仅总结步骤。原因是这些流程各有独立的授权、计数或交付规则。未知身份不放行。 |
| 成功标准 | 复杂任务的答案和证据不逊于直接调用，减少送入模型的中间数据；简单任务和关闭态不退化。安全与取消是上线前置条件，不用性能收益抵消权限风险。 |

“只读”约束的是**这次运行的能力**，不是把整个 Agent 变成只读，也不代表文件内容永远不出设备。用户仍能使用原生工具；模型本轮写的代码和最后返回的内容仍走普通会话存储和模型请求。实验室说明须写清这一点。

## 2. 架构与模块

```text
模型请求（普通 function calling）
  │ code_mode({code})
  ▼
Agent Loop → ToolCallDispatcher → ToolExecutionService → LocalToolHost.execute
  │                           外层：授权、取消、父调用记录、最终持久化
  ▼
CodeModeProvider → CodeModeRuntime ── start / cancel ──► 一次性 Node Worker
                       │                                 ├─ QuickJS 编译实例（仅编译）
                       │           有界消息               └─ QuickJS 执行实例（仅 kun SDK）
                       ├─ ToolBridge ◄── call / reply ────┘
                       │      ├─ 逐次校验步骤授权、参数、配额、重复调用
                       │      └─ 同一 LocalToolHost 的受限子执行入口
                       │             └─ builtin 受限文件读取分支
                       └─ Result + Trace → 一个父 tool_result：output / meta
```

**三条不可破坏的约束**：Worker 不持有 `ToolHostContext`；子调用不直接调工具实现；内部文件内容不通过更新事件、操作日志或 Artifact 绕回模型。

### 拟新增文件（相对于 `kun/src/`）

| 文件 | 唯一职责及入口 |
|---|---|
| `contracts/code-mode.ts` | 严格输入 schema、结果联合类型、错误码、SDK 数据类型。无 Node 依赖，不把授权令牌放进公共契约。 |
| `adapters/tool/code-mode-tool-provider.ts` | `buildCodeModeToolProvider()`：注册 `code-mode` 提供者，发现时检查开关与会话，执行时要求宿主签发的本次运行入口。 |
| `codemode/tool-catalog.ts` | `selectStepTools()`：交叉核对冻结、实时及本次模型请求目录，保留来源标识和准入版本；给提示词和 SDK 同一份方法名。 |
| `codemode/policy.ts` | `canOffer()`、`authorizeChild()`：身份、开关版本、工具来源、作用域、Hooks 和审批规则。拒绝原因只输出枚举。 |
| `codemode/runtime.ts` | `runCodeMode()`：一次运行一个 Worker，汇合超时、配置撤销、父取消和退出，统一收尾。依赖由宿主注入，不自行创建 ToolHost。 |
| `codemode/protocol.ts` | 版本化的 `start / call / reply / done / fail / cancel` 消息、长度上限、请求关联及两端校验。 |
| `codemode/quickjs-worker.ts` | 仅加载随包引擎，编译/执行、异步任务泵、句柄释放。不导入 Kun 的注册中心、真实工具、项目文件或设置。 |
| `codemode/sdk.ts` | 生成虚拟机内冻结的 `kun` 对象，方法通过闭包发送固定操作码。无通用 RPC、console、加载模块或主机对象。 |
| `codemode/tool-bridge.ts` | `invoke()`：严格解码、扣账、限流，调用宿主注入的 `executeRead`，筛选 `ToolHostResult.item` 后回包。 |
| `adapters/tool/code-mode-file-access.ts` | 四个内建工具共享的受限文件访问：路径校验、目录遍历、文本读取、字面量匹配、扫描和取消检查。不能从 Worker 导入。 |
| `codemode/budget.ts` | `TurnBudget / RunBudget`：先预留再排队，分开登记调用次数、扫描量、回传量、运行时间与并发。 |
| `codemode/result.ts`、`codemode/trace.ts` | 前者做有界 JSON 验证、脱敏和输出封装；后者只记录有限的步骤摘要，结算一次。 |
| `prompt/code-mode.ts` | `buildCodeModeInstruction(names)`：仅在可用时生成短说明和一个用法。普通工具说明、强制流程不变。 |

`codemode/` 只依赖数据契约和窄端口；`loop/` 持有回合状态，`adapters/tool/` 持有文件能力。Provider 不反向导入 Server，也不在注册阶段索取尚未构造的 `LocalToolHost`。这是避免注册中心与宿主循环依赖的关键。

## 3. 对外契约与模型示例

### 3.1 模型只提交代码

```json
{
  "name": "code_mode",
  "description": "Run a JavaScript async function body with the listed read-only kun methods. Await calls and return compact JSON with evidence. No Node, imports, network or writes.",
  "inputSchema": {
    "type": "object",
    "properties": { "code": { "type": "string", "minLength": 1, "maxLength": 16384 } },
    "required": ["code"],
    "additionalProperties": false
  }
}
```

建议 `providerId: 'code-mode'`、`providerKind: 'built-in'`、`toolKind: 'tool_call'`、`sideEffect: 'read-only'`、`policy: 'auto'`，四个 `effects` 字段为 `false`；Worker 是内部线程，不能发起主机命令。`auto` 只描述工具自身，不覆盖会话审批。不要往默认自动批准名单添加 `code_mode`。严格 schema 之外还要检查非空白与 **UTF-8 字节数**，不接受目录、超时、白名单、`providerId` 或第二层参数封套。

### 3.2 注入的 SDK（拟议 TypeScript 契约）

```ts
type Query = { path?: string; limit?: number }
type FileRef = { relative_path: string }
type Listing<T> = { matches: T[]; truncated: boolean }
type ReadTools = {
  read(a: { path: string }): Promise<FileRef & {
    content: string; revision: string; truncated: false
  }>
  glob(a: Query & { pattern: string }): Promise<Listing<FileRef>>
  grep(a: Query & { pattern: string; glob?: string; ignoreCase?: boolean }):
    Promise<Listing<FileRef & { line: number; text: string }>>
  ls(a?: Query): Promise<{
    entries: (FileRef & { name: string; kind: 'file' | 'directory' })[]
    truncated: boolean
  }>
}
type ReadName = keyof ReadTools
type KunSDK = Readonly<Partial<ReadTools>>
```

- **方法是当前步骤的子集**。没有 `read` 权限就不注入 `kun.read`，也不在提示词列出它。调用未知方法不能触发宿主执行。方法名、参数和数据结构均固定，不用完整工具 schema 占用上下文。
- `path` 默认为 `.`（`read` 必填），统一返回相对主根的 `/` 路径；`glob.pattern` 相对查询目录。`ls` 只列一层，`glob` 只列文件，`grep` 按行字面量查找，行号从 1 起。`limit` 为 1–100 的整数，默认 50。
- `read` 只返回可完整装入本次预算的 UTF-8 文本，不足则 `FILE_TOO_LARGE`，绝不把半份 JSON 当成整份。`revision` 用于标识观察版本，不保证跨文件快照。列表或搜索返回不完整时，必须设 `truncated: true`。不自动翻页，不接收原生 `cursor`、`expected_revision`、`offset` 或外部游标；需要分页时缩小范围或用原生工具。
- 局部数据错误（如文件消失、非文本、版本变化）以仅含 `code` 的 SDK 异常返回；脚本可捕获，但宿主仍标记结果不完整。拒绝、超限、取消均终止整次运行，不能被脚本捕获后伪装成成功。

### 3.3 可直接用于验收的脚本

下列内容即 `code` 字段，不带 Markdown 围栏。前提：当步有 `glob` 和 `read`。窄化搜索到 `packages/`，避免扫描整个仓库。

```js
const page = await kun.glob({ path: 'packages', pattern: '*/package.json', limit: 19 })
if (page.truncated) return { needsNarrowerQuery: true }
const groups = new Map()
for (const file of page.matches) {
  const text = await kun.read({ path: file.relative_path })
  const pkg = JSON.parse(text.content)
  const range = pkg.engines?.node ?? '未声明'
  if (!groups.has(range)) groups.set(range, [])
  groups.get(range).push({ name: pkg.name, path: file.relative_path })
}
return Array.from(groups, ([node, packages]) => ({ node, packages }))
```

核对点：这份工作区的 `@kun/provider-catalog` 来自 `packages/provider-catalog/package.json`，其要求为 `>=22.19.0`。其余四个包要求 `>=20`。这里比较的是**声明字符串**，不是断言这些范围互不兼容。若 `glob` 的结果超过 19 项，不能读完前 19 项就汇报全部。

### 3.4 模型可见结果与审计

```ts
type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type Summary = { calls: number; incomplete: boolean; failedReads: number }
type CodeModeOutput =
  | { ok: true; value: Json; summary: Summary }
  | { ok: false; code: string; hint: string; summary: Summary }
type CodeModeTrace = {
  version: 1; durationMs: number; inputBytes: number; outputBytes: number
  steps: Array<{ seq: number; tool: ReadName; status: 'ok' | 'error' | 'denied' | 'cancelled'
    durationMs: number; bytes: number; truncated: boolean; code?: string }>
}
```

Provider 返回 `{ output, isError: !output.ok, meta: { codeMode: trace } }`。`ok` 表示脚本运行成功，**不表示检索完整**。`summary` 由宿主计算，脚本只能提供 `value`，不能设置 `meta`、`isError`、`kind` 或覆盖统计。任何一页截断、扫描提前停止或捕获的读取错误都会使 `incomplete` 单调变为 `true`，提示模型说明范围。即使为 `false` 也仅表示工具未报告缺口，不证明脚本检查了所有文件。

`meta` 是客户端可见且可能持久化的结构，不是保密通道。只保留计数、枚举、耗时、字节数；不放源码、全文、绝对路径、检索词、堆栈或原始异常。中间更新如有需要，仅发送父调用的计数，不逐条发子结果。禁止将脚本 `value` 提升为工具结果顶层，避免伪造媒体、附件或其他工具输出。投影测试须覆盖实际模型适配器，而非只测 `JSON.stringify`。

## 4. 授权与内部接口

### 4.1 先取得当步能力，再逐次复核

现有 [回合目录](../../kun/src/loop/turn-tool-catalog.ts#L22) 会为稳定性复用已有工具集；[步骤准备](../../kun/src/loop/model-step-preparation-service.ts#L529) 的 `callableTools` 又按实时名称收紧。另一个易错点是 [构造 dispatch](../../kun/src/loop/round-outcome-recovery-phase.ts#L489) 传入的是 `prepared.allowedToolNames`，它不等于最终发给模型的工具集合。不能在 Provider 里重新 `listTools()` 就当成这一步的授权。

```text
父工具可用 = 合格会话 ∧ 实验开关开启 ∧ 本步确实允许 code-mode/code_mode
           ∧ 至少一个合格子工具 ∧ 无强制流程冲突

每个子调用 = 固定四工具白名单 ∩ 会话允许且未被拒绝的工具/提供者
           ∩ 冻结目录与当前 liveTools 中来源一致的记录
           ∩ callableTools ∩ 最终 request.tools
           ∩ 当前宿主真实策略、文件范围与剩余预算
```

工具匹配键是 `(providerId, providerKind, name, toolKind)`，另查 `sideEffect` 与 `effects`。只有 `builtin / built-in / {read,grep,glob,ls} / tool_call` 可通过。不能只看名称，也不接受 `find` 别名、同名扩展、动态 MCP 或自报只读标记。最终请求若只有名称，用冻结的来源映射核对实时记录；缺失、冲突或身份变化一律拒绝。父入口同样固定来源。只有 `code_mode` 而没有四个基础工具的 allow-list **不会获得间接读权限**。

先在步骤准备阶段移除不合格的 `code_mode` 并生成提示，再在最终 `request.tools` 处取交集、签发只属于本步骤的凭据。`requiredToolName`、无工具、强制总结和特殊恢复路径不签发。执行时再从实际会话和当前配置核实；不能把下一步的授权借给上一步。`allowedToolNames` 保留原义，不为此改变其他工具的调用行为。

### 4.2 宿主私有端口（签名示意，不是现有 API）

```ts
type StepGrant = Readonly<{
  threadId: string; turnId: string; stepId: string; epoch: number
  methods: readonly ReadName[]  // 宿主冻结的数组，已逐项核对 builtin 身份
}>
type RpcCall = { [K in ReadName]: {
  v: 1; type: 'call'; seq: number; tool: K
  args: NonNullable<Parameters<ReadTools[K]>[0]>
} }[ReadName]
interface RunPort {
  readonly grant: StepGrant
  readonly parentCallId: string
  readonly signal: AbortSignal
  // 闭包绑定本次父调用、真实上下文与预算。Worker 永远拿不到此函数。
  executeRead(call: RpcCall): Promise<ToolHostResult>
}
interface CodeModeRuntime {
  run(code: string, port: RunPort): Promise<{
    output: CodeModeOutput; isError: boolean; meta: { codeMode: CodeModeTrace }
  }>
}
```

1. `StepGrant` 是进程内凭据而非消息字段。`RoundOutcomeInput → ToolDispatchInput` 带可选步骤快照；调度器只给经过验证的父调用附加受控执行上下文。以宿主私有映射绑定实际凭据、预算和失效状态，不能仅相信可伪造的对象字段。调用结束、步骤结束或回合取消即注销，不存库、不写到模型参数。
2. 保留 `ToolHost.execute(call, context, onUpdate?)` 公共签名。将 `LocalToolHost` 的共同检查收进私有 `executeInternal(call, ctx, profile)`；正常调用默认 `normal`。父工具通过检查后，宿主为它的实际 `executionContext` 绑定 `RunPort`（如私有 `WeakMap`），Provider 执行时获取；没有绑定直接拒绝。无需在 Server 构造 Provider 时循环引用 Host。
3. `executeRead` 只接受经过验证的固定操作码和 DTO。宿主分配唯一子 `callId`（本次运行 ID + 序号），填入 `providerId: 'builtin'`、`toolKind: 'tool_call'`，**回到同一个 Host 的共同执行路径**，私有 profile 为 `code-mode-child`，不调用裸 `tool.execute()`、不创建宽权限的第二个 Host。标记不来自 `arguments`，子上下文不携带 `RunPort`，深度固定 1。
4. 复用真正的 `resolveTool`、沙箱、Plan、Hooks 适用性、运行策略与审批判定。子调用单独过检查，不继承父批准。执行前再次验证归一化后的参数及来源，防止封套或后续改写扩大读取。桥接只接受 `item.kind === 'tool_result'`、`callId/toolName` 一致且 `!item.isError` 的结果；`approved` 不是成功判据。仅用字段白名单转成 SDK DTO。

### 4.3 运行中撤权与默认拒绝

- `LocalToolHost.componentsFor()` 会为回合保存组件。仅在热更新时替换新 Registry 不足以撤销旧回合。由主宿主持有单调 `epoch` 与活动运行集合；在配置成功发布、相关策略或根目录变更时递增，通知旧运行取消。启动、每次排队出队、实际 I/O 前后和最终交付前都复核开关及版本。关闭立即阻止新子调用、丢弃迟到结果；重新开启最早在新合格回合可用。失败的配置预检不提前发布。
- 每次同时遵守当前回合固定视图与最新策略；检测到无法重建的策略变化直接 `POLICY_CHANGED`，不沿用旧的放行结果。对受限上下文不能通过删除限制字段使自己“符合条件”。
- 首版仅允许可无交互完成的普通会话。`always / untrusted / never` 不暴露；其他策略仍走真实判定。若父或子实际需要审批，返回 `APPROVAL_REQUIRED` 并提示用户使用原生工具，不代答、不弹一串隐藏审批。不得把策略改成 `auto` 或借用 `kunActionApprovalGrant`。
- 自定义 Pre/Post Hook 可能改参数、启动命令、接收原文或重写输出。首版用 [hookMatchesTool](../../kun/src/hooks/hook-engine.ts#L308) 对父及待开放的方法预检，匹配未审计 Hook 的工具不开放；通配符作用于父则整个入口不可用。执行在任何 Hook 运行前再次核对固定与当前 Hook 集，未知即拒绝。**不能清空 Hooks 来绕过安全检查**。现有内建设计质量 Hook 只匹配 `write/edit`，无需放宽。普通工具路径和会话生命周期 Hook 保持原样。

## 5. 从请求到返回

| 时序 | 执行者与动作 | 失败与退出 |
|---|---|---|
| 1. 准备 | 宿主检查 Lab、主会话和真实允许范围，构造步骤级方法列表；在最终模型请求处确认并签发。 | 不合格就不展示；旧目录或模型伪造调用也拒绝。 |
| 2. 派发 | 外层 `code_mode` 保持串行。`ToolExecutionService` 负责父事件和取消；Host 核对真实调用 ID、策略、代码大小、预算和 Hook，再建立 `RunPort`。 | 所有失败均不得启动 Worker 或消费文件数据。 |
| 3. 启动 | 启动一次性 Worker，只发送脚本、允许的方法名、必要的数字上限。编译、实例化、安装冻结 SDK，执行 async 函数体。 | 引擎缺失、语法错误、OOM、初始化超时给受控错误，不退回 `node:vm`。 |
| 4. 子请求 | SDK 发 `call`。宿主校验协议、预留预算、检查重复和并发，重新鉴权后执行受限内建工具。 | 拒绝、非法消息或预算耗尽关闭运行；文件局部错误可返回错误码。 |
| 5. 恢复 | Bridge 提取最小 DTO，计字节、脱敏后发送 `reply`。Worker 唤醒对应 Promise、推进任务，直至下一次请求或 `return`。 | 错序或重复响应、遗留未等待的请求、无进展的 Promise 不得当作成功。 |
| 6. 收尾 | 宿主检查最终值与撤权状态，生成 `{output, isError, meta}`；关闭端口、撤销凭据、取消剩余操作、销毁 VM 与 Worker。只交给外层持久化一次。 | 取消或超时优先于迟到的成功；整个回合停止时沿用现有中断语义，不强行再写一条结果。 |

### 5.1 Worker 和引擎

- 主机使用 `runtimeFileUrl(import.meta.url, 'codemode/quickjs-worker.js')` 指向固定编译产物。Worker 不使用用户源码作为 Node 入口，避免继承命令行预加载和环境变量，显式设置 `execArgv: []`、最小 `env`。仅从随包的可信依赖加载 WASM，不从项目目录解析模块。不给 guest 预打开目录、环境、stdio 输出通道、宿主定时器、`process/require/fetch`、模块加载器、原生扩展或可执行回调对象。
- 本机 `quickjs-wasi@2.2.0` 的一个关键限制：禁用 `Intrinsics.EVAL` 后，不能假设 `evalCode` 或 `compile` 仍可直接处理源码。采用**同一 Worker、两个顺序存活的 QuickJS 实例**。编译实例允许解析源码，仅 `compile` 固定 SDK 工厂与独立的 `(async function(kun){ "use strict"; … })`，不运行脚本、无桥接。销毁后由同版本执行实例 `evalBytecode`，只开必要的 `JSON / PROMISE / MAP_SET / REGEXP` 等经测试能力，不开 `EVAL / PROXY`，不提供 module loader。绝不接受来自模型、磁盘缓存或 RPC 的字节码。包装函数不是安全边界，不能把私有桥或宿主数据拼入用户源码。
- 通过 `newFunction` 暴露一个仅由 SDK 闭包持有的窄通道。`newPromise()` 建立待响应映射，宿主回包后 resolve/reject；每次进入 VM、回应到达后运行 `executePendingJobs()`，用 `resolvePromise()` 等待主函数。不能先阻塞等主 Promise 再泵任务。异常、悬空任务、未处理拒绝统一收尾；所有 handles、deferred 与 VM 在 `finally` 释放。
- Worker 只能改善调度与终止，**不是操作系统沙箱**。QuickJS/WASM、消息校验和宿主权限一起减少暴露面。VM 内存限制不等于进程 RSS 限制。若威胁模型要求抵御引擎漏洞或恶意并发改写文件树，需独立受限进程及平台级文件边界；未具备前不宣称强隔离或面向不可信多租户开放。

### 5.2 桥接协议

每次运行一个私有端口。以下表示消息含义；实际只传有长度上限的 UTF-8 JSON 数据，不共享对象原型、Buffer 引用或文件句柄。

```text
宿主 → Worker   start  {v:1, code, methods, limits}
Worker → 宿主   call   {v:1, seq:1, tool:'glob', args:{path:'packages',pattern:'*/package.json'}}
宿主 → Worker   reply  {v:1, seq:1, ok:true, value:{matches:[…],truncated:false}}
宿主 → Worker   reply  {v:1, seq:2, ok:false, code:'FILE_UNAVAILABLE'}  // 对另一次请求
Worker → 宿主   done   {v:1, value:…} 或 fail {v:1, code:…}
宿主 → Worker   cancel {v:1}  // 尽力通知；不依赖对方应答
```

按方向、版本、状态和精确字段校验。`seq` 从 1 单调分配，回应可乱序但必须对应唯一在途请求。拒绝重复请求、未知工具、伪造控制消息和结束后的任何数据。guest 到 Worker 只交有界原始字符串，Worker **先限长再 `postMessage`**，主机重复校验。深度、键数、嵌套数组和 UTF-8 总字节数均有上限。非有限数、函数、环、`BigInt`、`undefined`、访问器及危险键不作为结果；只接受普通 JSON 数据，禁止把不可信对象 merge 到选项或上下文。异常只回已知错误码与短提示，不回原始 `stack`。

## 6. 安全边界

### 6.1 文件能力：不只是检查工具名

[现有路径解析](../../kun/src/adapters/tool/builtin-tool-utils.ts#L43) 有额外工作区、附件、后台输出和 Full access 例外；[现有搜索](../../kun/src/adapters/tool/builtin-search-tools.ts#L224) 有多种后端；[普通 read](../../kun/src/adapters/tool/builtin-read-tool.ts#L147) 并非只返回纯文本。仅添加一个允许列表不能得到“主工作区纯文本只读”。

1. **收窄上下文**。真实 `threadId/turnId/workspace`、原有拒绝规则、读取范围、审批策略和取消信号不变。子调用固定 `sandboxMode: 'read-only'`、`allowHostReads: false`、无额外工作区；与原 `allowedReadPaths` 求交，空数组保持拒绝。无写授权、附件别名、知识库、后台输出、交互输入、ArtifactStore 和父调用授权；父级限制若无法等价保留就拒绝，而非删除后扩权。
2. **按实体校验**。仅允许主根相对路径；拒绝绝对路径、盘符、UNC、设备路径、`..` 段、NUL、控制字符、异常分隔符和 Windows ADS。禁止先归一化再悄悄接受越界输入。复用 `resolveWorkspacePath(..., { enforceWorkspaceBoundary: true })`，额外校验词法和物理路径、每级目录及每个候选文件；不跟随软链、junction、重解析点，不读硬链接多于 1 的文件、管道、设备或非普通文件。主根不能因本次脚本而改变。
3. **实际打开前后再核对**。使用平台支持的只读防跟随打开方式，核对父目录与文件身份、打开后 `fstat`、读取前后的大小和版本；按句柄限量读，不先 `stat` 再无界 `readFile(path)`。发现替换、无法验证身份或越界则停止并丢弃数据。`realpath` 加字符串前缀检查不能完全消除并发换链风险；不满足安全前提的平台禁用，不假装仅一个 `O_NOFOLLOW` 就能保护所有祖先目录。
4. **所有入口共享策略**。隐藏目录、`.git`、`.kun`、依赖与构建目录、`.env*`、密钥、凭据、证书、已知运行时数据及配置的禁止路径不得经 `ls/glob/grep` 间接列出或读取；显式 `read` 同样拒绝。保留已有忽略/排除规则，不能因换用扫描后端扩大可见范围；无法安全判定的候选跳过并标记不完整。忽略文件不是授权机制。跨范围错误不暴露绝对路径或文件是否存在。
5. **受限后端**。四个原生 LocalTool 在各自执行函数入口识别宿主内部 profile，走共享受限分支；无标记时保持原逻辑。目录按条目迭代，不能先遍历全部再切片。`glob` 仅支持字面量、`*`、`?` 与独立段 `**`，限制长度与深度，按段有界匹配；`grep` 强制字面量、可选忽略大小写、无正则/外部命令/上下文展开。只处理明确的 UTF-8 普通文本，拒绝二进制、图片、Office、PDF、压缩包及隐式转换。不得回落到外部 `rg/fd`、shell、OCR 或宽权限搜索。输出只含相对路径和所需字段。
6. **数据最小化**。宿主在交给脚本前及最终交付前执行敏感字段和文本过滤，遇到无法安全返回的内容明确报错，不能修改后仍声称精确统计。文件内容与脚本返回值都视为不可信数据，不转成指令、路径授权或工具调用。过滤不能识别所有秘密，也不能防止脚本变换已获准读取的数据；授权边界必须在读取之前。涉密目录不应开启此实验。

### 6.2 四条容易遗漏的副作用路径

| 现有行为 | 子执行要求 |
|---|---|
| 成功的 `read` 会调用 `ReadTracker.observeToolResult`，保存线程级读取凭证。 | 不更新主 Tracker，也不要清空主 Tracker。首版不需要子读取凭证；即使结果包含片段，后续 `edit` 仍需正常 `read`。 |
| `operationJournal.complete()` 保存输出，重复调用可能重放。 | 子调用不把原文写进主 journal，不读取旧结果；只保留运行内序号和结算状态。父调用仍走正常生命周期，命中重放前必须有同一有效授权与版本；跨步、撤权或版本不符拒绝重放，不把旧结果给新调用。 |
| `offloadLargeToolOutput()` 可能写 Artifact，`onUpdate`、`persistResult()` 可能发布内容。 | 子执行跳过外置、对话事件与持久化，禁用子进度原文。外层严格限制结果，不用 Artifact 绕开上限。父结果的 `meta` 也不存原文。 |
| 调度器只能直接看到一次 `code_mode`。 | 桥接在每个子请求调用同回合的重复失败保护 `inspect / recordResult`，以标准化参数计指纹，只给脱敏错误；额外收取回合级次数和扫描配额。任何未能传递的上级预算都不允许被隐藏，首版排除这类回合。 |

### 6.3 建议初始硬限制（不是当前产品配置）

| 资源 | 上限 | 执行位置 |
|---|---:|---|
| 脚本 / 最终完整 `output` | 各 16 KiB | 主机用 UTF-8 计量；最终还取现有上下文剩余预算的更小值，预留错误信封。超限拒绝，不能切坏 JSON。 |
| 单条参数 / 单条子结果 / 累计回包 | 4 KiB / 64 KiB / 512 KiB | Worker 和主机双检；先预算，后复制。`read` 的转义后信封也要装得下。 |
| VM 计算 / 端到端 | 2 s / 30 s | 累计编译、求值、任务泵和序列化占用的活跃时间，不计纯 I/O 等待；独立宿主墙钟覆盖启动、排队和 I/O。 |
| QuickJS 内存 | 64 MiB / 活跃实例 | 两个实例顺序存活，均设 `memoryLimit`；Worker 另设 V8 `resourceLimits`，限制运行中实例总数，不能当作 WASM 或 RSS 硬上限。 |
| 子调用 / 回合 | 20 次每运行；每回合最多 2 次运行、40 次请求 | 发起时扣账，失败、取消、重复请求不退；回合上限更小时从严。上下文压缩或重试不重置。 |
| 并发 | 外层串行；内部至多 3 | 取已有并发策略、剩余名额和 3 的最小值；无法证明安全时串行。相同指纹不并发；队列含在 20 次内。首个实现可先固定 1。 |
| 目录与读量 | 深度 12、4,096 项、单文件 256 KiB、每次运行累计扫描 8 MiB | 文件访问层按实际目录项和读取字节计费，含无匹配文件、被过滤项和重复读取。共享计数先预留；及时停止，不把“未命中”当“扫完”。 |
| JSON 与审计 | 深度 12、节点 2,048；最多 20 条步骤、`meta` 8 KiB | 只接收有界数据树；审计超额时仅保留总计。单个路径 ≤ 512 B，模式 ≤ 256 B。 |

上限固定在宿主侧，模型、项目文件和脚本均不能调大。`Promise.all` 只能进入同一队列。一次运行内无论发起多少请求，独立 Worker 看门狗都不重置。`interruptHandler` 用于打断活跃 VM，主线程另设强制终止计时，防止编译、原生内置函数或死循环不响应；不以 guest 自报耗时作为唯一依据。

### 6.4 取消、异常与收尾

状态机：`created → running → closing → settled`；所有成功、失败、撤权、用户停止、Worker 错误/退出走同一个 `finishOnce`。`running` 才能接收 RPC。父 `abortSignal`（包含单工具停止和回合停止）、撤权信号及超时汇入运行级控制器。先阻断新请求，再撤销排队项、中断 I/O、关闭端口、终止 Worker、解除监听、释放预算并记录终态。VM 阻塞时不要依赖其处理 `cancel` 消息。已进入 OS 的读取未必能立即停止；对迟到结果只清理不交付，未释放的 I/O 仍占并发名额。

| 类别 | 示例 | 对模型的行为 |
|---|---|---|
| 输入/代码 | `INVALID_INPUT`、`COMPILE_ERROR`、`SCRIPT_ERROR`、`UNAWAITED_CALL` | 一个短的定位提示；不回显原文、绝对路径和堆栈。 |
| 能力 | `NOT_ALLOWED`、`POLICY_CHANGED`、`APPROVAL_REQUIRED`、`HOOK_UNSUPPORTED` | 终止全部请求，不暴露剩余内容，不换工具自动重试。 |
| 局部数据 | `FILE_UNAVAILABLE`、`FILE_TOO_LARGE`、`FILE_CHANGED` | 可由脚本捕获，宿主标记 `incomplete`；未捕获则父调用失败。 |
| 资源/协议 | `BUDGET_EXCEEDED`、`TIMEOUT`、`MEMORY_LIMIT`、`RESULT_TOO_LARGE`、`INVALID_MESSAGE` | 不返回截断 JSON 或部分敏感结果，提示缩小范围。 |
| 用户停止/回合停止 | `tool_cancelled_by_user` / 父 signal | 复用既有取消语义，不生成第二个错误结果。 |
| 依赖/运行环境 | `RUNTIME_UNAVAILABLE`、`WORKER_EXIT` | 停用当前不可用入口；保留原生调用，禁止启用其他 JS 执行方式。 |

## 7. 现有源码改动地图

以下是**后续实现清单**，不是本次已经修改的文件。新模块见第 2 节。链接相对本文，可直接跳到锚点。

### A. 主 Agent 注册与步骤授权（必须）

| 现有文件 | 建议改动 |
|---|---|
| [server/runtime-composition-registry.ts](../../kun/src/server/runtime-composition-registry.ts#L418) | 只在主 `new CapabilityRegistry([...])` 中加入开关控制的 Provider，不塞进共享 `baseToolProviders`。 |
| [server/runtime-composition-config.ts](../../kun/src/server/runtime-composition-config.ts#L396) | `nextRegistry` 同样注册；[成功发布点](../../kun/src/server/runtime-composition-config.ts#L530) 与 [Host 组件替换](../../kun/src/server/runtime-composition-config.ts#L569) 同步推进版本、作废旧运行。 |
| [server/runtime-composition-agent.ts](../../kun/src/server/runtime-composition-agent.ts#L110) | 给主 Host 注入运行工厂、只读策略与当前配置查询；不要给 child Host 注入。 |
| [loop/turn-context-resolver.ts](../../kun/src/loop/turn-context-resolver.ts#L295) | 按真实 thread/turn（含活动 Goal、Room、扩展预算与入口身份）过滤发现结果。不可仅依靠缺省 `agentSurface`。 |
| [loop/model-step-preparation-service.ts](../../kun/src/loop/model-step-preparation-service.ts#L490) | 在 `preparePrivateDelivery` 后、[callableTools](../../kun/src/loop/model-step-preparation-service.ts#L529) 与提示词构造前过滤父工具；用真实来源而非只用名称生成方法集。 |
| [loop/model-step-service.ts](../../kun/src/loop/model-step-service.ts#L617) | 以有效请求的 `request.tools` 最终收紧；将本步骤授权随 `roundOutcome.resolve()` 传下去。无工具/恢复路径不签发。 |
| [loop/round-outcome-state.ts](../../kun/src/loop/round-outcome-state.ts#L39) · [round-outcome-recovery-phase.ts](../../kun/src/loop/round-outcome-recovery-phase.ts#L426) · [turn-execution-types.ts](../../kun/src/loop/turn-execution-types.ts#L171) | `RoundOutcomeInput → ToolDispatchInput` 增加可选内存快照；不要改公共模型请求或持久化的 `TurnItem`。 |
| [loop/agent-loop-base.ts](../../kun/src/loop/agent-loop-base.ts#L417) · [agent-loop-turn-lifecycle.ts](../../kun/src/loop/agent-loop-turn-lifecycle.ts#L271) | 复核当前 thread 身份与限制；让运行预算与 `toolStormBreakers` 同时创建、[同时释放](../../kun/src/loop/agent-loop-turn-lifecycle.ts#L473)，复用回合重复失败保护。 |
| [loop/tool-call-dispatcher.ts](../../kun/src/loop/tool-call-dispatcher.ts#L94) · [tool-context-factory.ts](../../kun/src/loop/tool-context-factory.ts#L31) · [ports/tool-host.ts](../../kun/src/ports/tool-host.ts#L109) | 只在串行父调用的执行副本上绑定本次步骤授权、预算与取消上下文；可选进程内字段，不向普通工具、发现上下文或模型暴露执行端口。 |
| [prompt/kun-system-prompt.ts](../../kun/src/prompt/kun-system-prompt.ts#L44) | 在 `buildToolPreferenceInstruction()` 条件接入短说明，保持 `fast_context` 优先。脚本模拟读取不能替代编辑前的原生 `read`。 |

### B. 宿主与文件工具（必须）

| 现有文件 | 建议改动 |
|---|---|
| [adapters/tool/local-tool-host-core.ts](../../kun/src/adapters/tool/local-tool-host-core.ts#L81) · [local-tool-host-types.ts](../../kun/src/adapters/tool/local-tool-host-types.ts#L73) | 抽共同执行路径、注入受限端口、检查父子来源及 Hook、拒绝交互式提权。[重放](../../kun/src/adapters/tool/local-tool-host-core.ts#L387)、[执行上下文](../../kun/src/adapters/tool/local-tool-host-core.ts#L411)、[读取记录与外置](../../kun/src/adapters/tool/local-tool-host-core.ts#L482)、[回合固定组件](../../kun/src/adapters/tool/local-tool-host-core.ts#L498) 分别按第 4、6 节处理。 |
| [adapters/tool/builtin-read-tool.ts](../../kun/src/adapters/tool/builtin-read-tool.ts#L37) | 在普通读取及分类之前分派受限文本路径。仅用受信执行上下文，不接受模型传来的 `restricted` 开关。 |
| [adapters/tool/builtin-search-tools.ts](../../kun/src/adapters/tool/builtin-search-tools.ts#L80) | 在 `ls`、[glob](../../kun/src/adapters/tool/builtin-search-tools.ts#L136)、[grep](../../kun/src/adapters/tool/builtin-search-tools.ts#L382) 进入通用后端前走受限文件访问层，拒绝别名和回落。 |

### C. 配置、桌面端和发布（完整 MVP 必须）

| 现有文件 | 建议改动 |
|---|---|
| [kun/src/config/kun-config-application.ts](../../kun/src/config/kun-config-application.ts#L358) | `LabConfigObjectSchema` 增 `codeMode: {enabled:false}`，严格校验，整段 `lab` 缺失时仍关闭。 |
| [app-settings-types-kun-lab.ts](../../src/shared/app-settings-types-kun-lab.ts#L54) · [app-settings-kun-lab-defaults.ts](../../src/shared/app-settings-kun-lab-defaults.ts#L10) · [app-settings-kun-merge.ts](../../src/shared/app-settings-kun-merge.ts#L480) | `KunLabSettingsV1` 与 patch、真实默认值、旧设置兜底、[部分更新](../../src/shared/app-settings-kun-merge.ts#L512)。不能只改总 defaults 文件。 |
| [src/main/ipc/app-ipc-schemas/settings-lab.ts](../../src/main/ipc/app-ipc-schemas/settings-lab.ts#L26) · [src/main/runtime/kun-runtime-config-service.ts](../../src/main/runtime/kun-runtime-config-service.ts#L369) | 允许 IPC patch；`labConfigForRuntime()` 显式传递 `lab?.codeMode?.enabled === true`，验证开关能到运行时。 |
| [settings-section-laboratory.tsx](../../src/renderer/src/components/settings-section-laboratory.tsx#L70) · [中文文案示例](../../src/renderer/src/locales/zh/settings/migration-system.json) | 添加开关和启用计数，可新增同目录 `settings-section-lab-code-mode.tsx`。同步 `src/renderer/src/locales/{zh,en,hi,ja,ko,ru,th}/settings/migration-system.json`。首版复用已有工具卡片和停止功能。 |
| [kun/package.json](../../kun/package.json) · [kun/package-lock.json](../../kun/package-lock.json) · [根 package.json](../../package.json) · [根 package-lock.json](../../package-lock.json) | `quickjs-wasi` 当前为间接依赖；建议两端将通过审查的同一版本列为生产直接依赖并同步锁文件。当前探针版本 `2.2.0`，升级需复测编译与执行兼容。 |
| [electron-builder.config.cjs](../../electron-builder.config.cjs#L167) · [scripts/after-pack.cjs](../../scripts/after-pack.cjs#L45) · [scripts/after-pack.test.cjs](../../scripts/after-pack.test.cjs) | 确认根 `node_modules/quickjs-wasi/**/*` 实体解包；[提升清单](../../scripts/after-pack.cjs#L113) 已含引擎，会删除 Kun 重复副本，不能只查 `kun/node_modules`。补查 `kun/dist/codemode/quickjs-worker.js`、根包 JS 入口及 `quickjs.wasm`，并从真实安装包启动 Worker。 |

### D. 先复用、不默认修改的文件

- [runtime-composition-services.ts](../../kun/src/server/runtime-composition-services.ts#L574)：核对 `builtin` 的来源；[子 Registry](../../kun/src/server/runtime-composition-services.ts#L637) 共享这里的提供者，不在此注册新工具。
- [capability-registry.ts](../../kun/src/adapters/tool/capability-registry.ts#L105)、[sandbox-policy.ts](../../kun/src/adapters/tool/sandbox-policy.ts#L140)、[plan-mode-tool-policy.ts](../../kun/src/adapters/tool/plan-mode-tool-policy.ts#L54)：继续使用原有发现、解析和沙箱规则，不为 Code Mode 新增绕行例外。Plan 默认可能接受 `read-only` 分类，所以必须在 Provider 和执行入口显式排除。
- [tool-dispatch-policy.ts](../../kun/src/loop/tool-dispatch-policy.ts#L29)、[tool-storm-breaker.ts](../../kun/src/loop/tool-storm-breaker.ts#L81)、[tool-execution-service.ts](../../kun/src/loop/tool-execution-service.ts#L96)：沿用外层串行、重复失败保护和单工具停止，不把 `code_mode` 加进普通并行读取名单。若父结果仍未受模型源结果预算约束，在 `result.ts` 先收紧并补集成测试。
- [builtin-tool-utils.ts](../../kun/src/adapters/tool/builtin-tool-utils.ts#L43)、[read-tracker.ts](../../kun/src/adapters/tool/read-tracker.ts#L55)、[operation-journal.ts](../../kun/src/reliability/operation-journal.ts#L52)、[local-tool-host-runtime.ts](../../kun/src/adapters/tool/local-tool-host-runtime.ts#L9)：复用路径解析；在 Host 调用点隔离副作用，不改变其他工具的读取、重放或外置语义。
- [secret-redaction.ts](../../kun/src/config/secret-redaction.ts#L39)、[ports/tool-host.ts](../../kun/src/ports/tool-host.ts#L375)、[compat-message-projector.ts](../../kun/src/adapters/model/compat-message-projector.ts#L276)：复用敏感文本过滤与 `output/meta` 分离；不增加模型协议或新消息种类。
- [runtime-file-paths.ts](../../kun/src/runtime/runtime-file-paths.ts#L33)、[build-runtime-bundles.mjs](../../kun/scripts/build-runtime-bundles.mjs#L19)：按编译根定位 Worker，不假设 bundle 与 Worker 相邻。先验证 `tsc` 产物与最终安装包，确有遗漏再改构建清单。

## 8. 落地顺序与验收

| 顺序 | 可合并的最小结果 | 通过条件 |
|---|---|---|
| 1. 离线运行器 | 契约、引擎依赖、Worker、SDK、假 Bridge；无真实工具和注册。 | 两次异步调用和一次 JSON 分组成功；同步死循环、微任务死循环、未决 Promise、OOM、超长响应、任务未等待均可收尾。 |
| 2. 权限与受限读取 | 步骤快照、Host 子执行、四工具严格子集、预算与审计；只在测试中装配。 | 下表所有越权和副作用反例通过；正常 `read`、`edit`、搜索、审批、Hook 和外置回归不变。 |
| 3. 默认自动接入 | 主注册、热更、Lab、提示词、父工具事件、实体打包。 | 关闭时目录和提示词与基线一致；开启后示例得到正确分组；关闭中途执行立即阻止新读；桌面安装包能启动、停止、再次运行。 |
| 4. 小范围验证 | 固定任务集，直接调用与按需 Code Mode 比较。 | 权限违规、主读取凭证污染、泄漏中间原文、重复终态、残留 Worker 均为 0；质量不降才评估收益，未达标保持关闭。 |

**建议新增测试**：`kun/src/codemode/{runtime,tool-bridge,policy,budget,result}.test.ts`、`kun/src/adapters/tool/{code-mode-file-access,local-tool-host-code-mode}.test.ts`、`kun/src/loop/code-mode-dispatch.test.ts`、`kun/src/server/code-mode-runtime-config.test.ts`，以及桌面设置往返和安装包检测。用可控时钟、临时工作区、实际 `LocalToolHost` 和真实模型投影器分层测试。

| 用例 | 必须观察到的行为 |
|---|---|
| 首次启动、旧配置、显式关闭、子 Agent、Plan、强制工具、模型请求实际无工具 | 看不到 schema 和专用提示；直接伪造 `code_mode` 也不能启动。 |
| 步骤只有 `glob` 无 `read`、同名来源替换、旧授权重放、热更新/撤权恰逢排队 | SDK 方法集收窄；禁止的操作在文件 I/O 前被拒；旧结果不得交付。 |
| 命中用户配置 Hook、需要审批、伪造嵌套参数、递归、`find`、MCP | 不运行命令、不清空策略、不创建审批授权、不进行任何隐藏替代调用。 |
| `../`、绝对路径、链接、junction、范围内目录指向范围外、隐藏凭据、二进制、巨大目录 | 四种工具均不能读取或枚举越界数据；不泄漏绝对路径，扫描有上限，截断可见。 |
| 内部读后立即模拟 `edit` 前置校验；另一个文件已有正常读取凭证 | 未读凭证仍缺失，已有凭证不丢；普通 `read` 后正常校验通过。无需真的编辑文件。 |
| 给文件放置唯一哨兵字符串，脚本只返回计数 | 模型兼容消息、父 `meta`、更新事件、日志、主 journal、Artifact 均无哨兵；只有一对父调用/结果。 |
| 21 个请求、并发风暴、重复失败、结果恰达/超过限制、多字节字符 | 第 21 个请求不执行；实测并发不超过准入值；不产生非法 JSON；跨运行不重置回合配额。 |
| 在编译、计算、扫描、等待响应和最终交付各阶段取消，模拟 Worker 崩溃及迟到消息 | 仅一个终态；停止后无新 I/O、无迟到成功、无等待句柄或 Worker 泄漏。 |
| macOS / Windows / Linux 打包安装，分别移除测试包中的引擎或 Worker | 正常包能跑真实脚本；缺件时明确不可用，不从工作区加载代码。 |

**收益验证**：同一模型、仓库快照和问题，比较直调（含优化过的单次 `grep`）与允许 `code_mode` 两组。包含单次查询、多个 manifest、跨文件计数、无匹配、部分失败五类任务；记录正确率、证据可追溯性、脚本失败/回退率、模型请求数、真实输入/输出与缓存 token、总耗时中位数和 P95。计算完整请求成本，包含 SDK 提示词和生成的代码；历史消息字节数不等同于账单或延迟收益。

**回滚**：关闭 Lab 开关使活动授权失效、停止 Worker、拒绝旧目录调用。后续步骤不再展示，自然回到原生工具；不删除历史结果，不重放脚本，不需要会话数据迁移。

## 9. 已验证与未验证

本次设计阶段读取了当前源码，并在本机 Node `25.2.1`、现有间接依赖 `quickjs-wasi@2.2.0` 上做过临时内存探针。顺序编译/执行实例可在 Worker 中完成两次模拟异步读取；独立探针中运行实例无法使用 `eval`、函数构造器和模块导入，同步死循环可被中断。这些是引擎可行性证据，**不是安全证明**。

另将第 3.3 节脚本原样交给 Worker 内的 QuickJS 执行。宿主用 `packages/*/package.json` 五份真实文件的内容模拟 `glob/read` 回包：正常路径一次 `glob`、五次 `read`，4 + 1 分组以及每个包名和相对路径均与原文件一致。模拟 `glob` 截断时，脚本要求缩小范围且没有继续读取；模拟第二次 `read` 失败时，脚本没有返回误导性的部分分组。这里验证的是示例和异步消息路径，不是 Kun 文件访问策略。

当前实现见 [策略](../../kun/src/codemode/policy.ts)、[执行器](../../kun/src/codemode/runtime.ts)、[Worker](../../kun/src/codemode/quickjs-worker.ts)、[受限文件访问](../../kun/src/adapters/tool/code-mode-file-access.ts) 和 [宿主测试](../../kun/src/codemode/code-mode.test.ts)。默认可用而非强制执行；只在 GUI 主 Agent 的代码场景开放。每轮最多两次，每次串行处理最多 20 个请求；`grep` 仅支持字面量，`read` 只返回完整小文件。子请求出错会终止整个脚本，结果为 `{ok,value?,code?,summary:{calls,incomplete}}`，步骤元数据不含正文。使用真实 LocalToolHost 手动注入本步授权后，在仓库 `packages` 目录验证了 4 + 1 分组。

安装包加载、平台文件竞态、真实模型稳定性、完整安全矩阵和 A/B 性能都仍是实现后的验收项。
