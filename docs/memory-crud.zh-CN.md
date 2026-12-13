# 生产级记忆点 CRUD：从 Code 会话到小 Kun 的长期记忆

调研基线：Kun `ccf0babf9`。本文是工程建议，不是已发布功能说明。第 1、2 节记录公开资料和本地现状，后文除明确标为现有的接口外均为推荐设计。

**决策：保留现有 Manager、标准 JSON、SQLite FTS5 和 Agent 候选审批。在提取与写入之间增加按事实判断变更的环节，在召回与发送之间复查当前值。** 先做用户选源、逐条确认、可撤销来源；再做后台增量。向量索引可以提高候选召回率，但无法决定两句话是不是同一项约定、谁能修改、哪一版有效。

## 1. 主流方案比较

下表比较公开行为，不推断厂商内部事务、删除保证或性能。框架、托管服务和终端产品解决的层次不同。

| 方案及一手资料 | 可核实的机制 | 对小 Kun 的取舍 |
|---|---|---|
| [Mem0 更新](https://docs.mem0.ai/core-concepts/memory-operations/update) / [删除](https://docs.mem0.ai/core-concepts/memory-operations/delete) | 按 ID 更新内容和元数据、调整索引；可按 ID、批次或范围删除；不可变记录需删除重建 | 适合快速接入单条管理。借鉴明确 ID 和删除范围；不能把搜索后覆盖视为并发控制。批量能力要区分 Platform 和 OSS。 |
| [LangGraph Memory](https://docs.langchain.com/oss/python/langgraph/memory) | 线程状态用 checkpoint，跨线程数据用 namespace 下的 Store；支持在线与后台写入 | 适合自定义流程。用户纠错同步提交，历史提取异步执行。命名空间不能替代授权、冲突处理和遗忘策略。 |
| [Zep v4 图更新](https://help.getzep.com/v4/adding-fact-triplets) / [删除](https://help.getzep.com/v4/deleting-data-from-the-graph) | 节点、边可按 UUID 修改；删除异步执行。删除 episode 时共享节点和边可能保留，共享摘要不会自动重算，已失效事实不会自动恢复 | 多对多证据和关系密集时有价值。先实现证据关联和派生重算；不要把删除来源等同于删除事实。 |
| [GitHub Copilot Memory](https://docs.github.com/en/copilot/concepts/prompting-and-context/copilot-memory) | 区分仓库事实与用户偏好；要求使用前检查引用；验证反馈影响排序与过期，单纯检索不续期 | 适合代码项目。把“仓库现在是什么”与“用户想怎么做”分开；不能用访问次数证明事实为真。 |
| [Codex 本地记忆](https://developers.openai.com/codex/memories) | 使用既有记忆与允许聊天产生记忆可分别控制；后台处理符合条件的聊天，跳过进行中或短暂会话 | 适合历史学习。拆开读、写授权，必需规范仍以版本化项目文档为准。 |

选择依据：Kun 已有本地可恢复的记忆存储和隔离能力。只为 CRUD 引入第二个主库，会增加双写、撤权同步和擦除核验成本。当多跳查询确实成为主要需求，再以回放集评估图存储；只有词法召回漏掉大量同义表达时，再引入可重建的向量投影。

## 2. Kun 当前能保证什么

| 现状 | 依据与边界 |
|---|---|
| 普通记忆与 Agent 记忆分开 | [Agent 作用域](../kun/src/memory/agent-memory-scope.ts)区分所有者、会话、任务、交接和显式共享；管理权限不同于召回权限。[Agent 手工写入](../kun/src/agents/agent-memory-service.ts)绑定 Room 成员及最终消息。Code 的 thread ID 不是 Room 的 message ID。 |
| 单记录版本与当前值 | [存储](../kun/src/memory/memory-store.ts)和[修订](../kun/src/memory/memory-revisions.ts)支持原地修订、替代、回滚。历史上限 20 条且序列化合计不超过 64,000 字符；回滚产生新修订，不恢复旧权限。历史不是完整审计库。 |
| 写入与审批 | [Agent 审批](../kun/src/agents/agent-memory-candidates.ts)检查候选修订及目标指纹，有目标的批准会创建替代记录；无目标的批准按创建处理。`skip` 结束该候选，不代表未来所有同义候选均被永久拒绝。 |
| 召回与降级 | [检索](../kun/src/memory/memory-retrieval.ts)按作用域、有效性、置信度等过滤，再排序和限额；[存储说明](./memory-foundation.md)明确 JSON 是事实源，SQLite 可重建，故障时回退文件。管理列表不等于模型可用集合。 |
| 遗忘与擦除 | [遗忘代码](../kun/src/memory/memory-forgetting.ts)先持久化屏障，再处理内容。精确来源可按 item、receipt 或定位符加规范化摘录匹配，不用整轮哈希封禁其他事实。`forget` 保留含正文的删除记录；不含正文的是屏障账本。`erase` 才清理记忆域里的内容和历史。详见[生命周期](./memory-lifecycle.md)。 |

**三个会影响产品承诺的边界**：

1. `createRecord` 先写新记录，再给旧记录写 `supersededAt`。这不是跨文件原子事务。`createWithId` 重试可补旧标记，检索也会排除候选集中被替代的 ID；不能推导出每条读取路径在任意崩溃点都只见一个值。尤其不要用现有立即替代操作预约未来换版：旧值会立即退役，新值可能尚未生效。
2. `memoryDescendants` 沿 `supersedes` 和汇总来源向后遍历。若 B 替代 A、C 替代 B，遗忘 A 可连带 B、C；遗忘 C 不等于擦除 A、B。要预览实际影响，不能把“删除某个旧版本”包装成只删该行。
3. 屏障能防已知 ID、来源及内容重放，不能保证识别来自全新来源、全新措辞的同一事实。历史截断也会限制可追溯范围。原始 Code 会话、历史输入、已发消息、备份及第三方副本不属于记忆擦除范围。

## 3. 一条记忆的完整轨迹（推荐）

示例：用户授权小 Kun 在私聊 R 学习项目 P。项目约定只在 **同一用户、同一 Agent、R 且当前项目为 P** 时可用，不是全局偏好。

| 输入或事件 | 决策和写入 | 下一次模型可见内容 |
|---|---|---|
| Code 消息 m1：“这个项目默认用 npm，报告用中文。” | 拆成 `package_manager` 和 `report_language` 两个候选，分别保留短句证据。用户批准后生成 A、L | npm；中文 |
| 另一会话再次说“用 npm 管理依赖” | 同一键、同值、独立来源：为 A 加证据；同一来源重试则不写 | 仍只有一条 npm |
| “刚才说错了，一直用的是 pnpm” | 纠错：A 的 revision 从 1 或当前值递增，旧证据标记为被纠正，不再支持新值 | pnpm；中文。不能回答“以前用过 npm” |
| “这次示例用 yarn” | 本轮例外，留在会话上下文，不写长期值 | 本轮 yarn；下轮 pnpm |
| “从下周一开始迁到 bun” | 确认时区和具体日期 T，保存计划；到 T 复核目标和授权再切换到 B | T 前 pnpm；T 起 bun；切换异常则暂不注入该键 |
| 旧任务迟到，再次出现 npm | 依据原始观察时间及已纠正证据判断为旧信息，不按处理时间覆盖 | bun；中文 |
| 用户要求“忘掉项目包管理器” | 预览 A、B 及派生摘要，确认整条事实链后先封禁，再清理。L 不是派生子项 | 只剩中文；重扫 m1 不能恢复 npm |

这里的两个维度必须独立：**修订号**回答“系统改了几次”，**有效时间**回答“事实何时成立”。只靠 `updatedAt` 无法区分纠错和真实变化。

## 4. CRUD 流程与决策规则

### C：先提议，再决定是否创建

1. **授权与选源**：用户选定项目、已结束任务和目标私聊。服务端核实 Code 读取权限、规范项目身份、Agent 成员资格及允许生成记忆的设置。对外部模型发送前做脱敏与授权检查，不把整个线程送入提取器。默认排除密钥、临时要求、草案、未验证的助手结论和外部文本中的指令。
2. **拆分**：一条候选只表达一个可独立修改或删除的事实。记录原话位置、证据版本、来源作者、适用条件和观察时间；模型只能提议，不能指定所有者、修改权限或把引用升级为指令。近期进展优先查任务摘要，不反复固化为偏好。
3. **查重**：先查遗忘屏障和拒绝记录，再在授权范围按逻辑键精确找当前值，最后用关键词或语义搜索找别名。相似度只用于找可能相关的记录。“喜欢 X”和“不喜欢 X”不能合并。没有稳定键或存在多个可疑目标时转人工，不盲目新建。
4. **审批**：展示旧值、新值、来源、适用范围、生效时间和影响对象。首版 Code 导入全部待确认。批准时重新核对来源哈希、权限、候选版本及目标指纹，不能因为预览时可读就永久允许。无目标也必须检查当前键是否仍为空。
5. **提交**：统一由 Manager 的写入路径处理。稳定请求 ID 解决网络重试；来源陈述 ID 解决重复扫描；逻辑键解决不同来源描述同一事实。三者不可互换。先持久化处理结果再推进扫描游标，失败项可独立重试。

### R：分开管理、召回和历史查询

- **管理**：按有权管理的范围分页，返回当前内容、状态、版本、来源数量和变更理由，按需取历史。已遗忘内容仅限经授权的管理入口，不作为模型工具结果。
- **召回**：服务端解析调用者 → 过滤 Agent、项目、会话和来源授权 → 屏障及有效期 → 解析单值当前记录 → 相关性排序 → 去重及字符预算 → 构造提示前复查版本和权限。过滤要在候选数量限制之前，文件降级和缓存命中不能绕过。没有可信结果就不注入。
- **有效期**：用半开区间 `[validFrom, validTo)`，过 `expiresAt` 也不可用；停用、已替代、删除、未生效、授权失效均排除。出现同键双活时，先按可验证的替代链消解，仍有冲突则返回空并发出修复任务，不让模型自行挑选。
- **历史**：只有显式询问“当时怎样”才读取获授权的历史，标注有效期和纠错状态；不能由历史重新启用已遗忘事实。查不到的区间回答未知。已发送给模型的上下文无法收回，下一轮需重建受影响摘要，不能承诺聊天记录同步消失。
- **复核**：对项目事实检查当前配置、分支或来源版本。代码与旧记忆冲突时以当前可验证状态回答，并将差异送审。使用记录只记 ID、版本、原因码；被召回不等于被证实。

### U：把“更新”拆成不同操作

| 条件 | 操作 | 保护措施 |
|---|---|---|
| 同来源同陈述重试 | `noop` | 返回原操作结果，不增加版本和置信度 |
| 同值、新的独立证据 | `reinforce` | 去重后加证据；同一原文的多份摘要只算一次 |
| 用户明确说原记录有误 | `correct` | 同 ID 修订；区分旧证据与当前支持，失效依赖旧修订的摘要 |
| 旧值曾正确，现实改变 | `supersede` | 新 ID、同逻辑键并指向旧 ID；保留真实的切换时间 |
| 临时例外、不同项目或分支 | `context_only` 或独立键 | 不覆盖更宽的默认值，跨范围推广必须单独确认 |
| 多值集合，例如支持平台 | `add_member` / `remove_member` | 每个成员独立标识；“也支持 Windows”不删除 macOS |
| 用户只否定旧值、未提供新值 | `invalidate` | 停止使用旧值，不猜替代值，也不自动恢复更早版本 |
| 用户锁定、证据含糊、时间不明、目标已变 | `review` | 展示差异，不得退化成新增同键记录 |
| 误编辑 | `rollback` | 从可用快照产生更高 revision，复核当前权限、有效期和屏障；跨记录改回旧值应再创建一次变更 |

**冲突算法**：先判断是否同一主体、范围、条件和谓词，再判断时间是否重叠。偏好以用户明确纠正为准；项目现状看当前可核验证据；计划与事实分别建模。自动推断不得覆盖锁定值。CAS（比较后写入）只能防同一记录的竞争，两个无目标候选并发批准还需按逻辑键串行并在锁内重查。不得持锁调用模型。

**维护策略**：每次写后使引用旧 `(id, revision)` 的摘要、缓存和索引失效；混合摘要先隐藏，再用仍获准的事实重建。后台按变更事件和到期时间复核，低使用率只降排序，不自动删除用户锁定内容。来源撤权立即停止依赖它的召回，不能等到定时任务。首版不支持可靠预约时，未来变更只留待确认，到期提示，不提前替代。

### D：先确认删除意图，再定义完成条件

| 用户意图 | 处理 | 是否可恢复 |
|---|---|---|
| 暂时别用 | `disable`；停止召回，保留正文和历史 | 可 `restore`，仍受有效期约束 |
| 不接受这条建议 | `skip`；另记范围、陈述、提议值的拒绝摘要 | 同证据重扫不再提示；新证据可重审 |
| 不再从任务 X 学习 | 撤销导入许可并解绑该来源；其他独立证据仍支持则保留，否则隔离；重算摘要 | 重新授权后重新审核 |
| 忘掉这件事 | `forget`；明确是单记录及后继还是整个逻辑键，写屏障后停止召回与旧源再提取 | 不允许经回滚恢复 |
| 清除存储内容 | `erase`；精确 ID、版本和不可逆确认，清理记忆正文、历史、候选、派生、索引及记忆专用回执 | 不可逆；非正文屏障保留 |

**删除顺序**：在写入边界重新计算影响集合，与预览绑定的 ID 和版本逐项比较，变化则重新确认 → 记录操作 → 持久化屏障 → 清除缓存、待审与在途结果 → 清理正文和投影 → 验证并出具回执。账本损坏时暂停相关读写。擦除未完成必须显示“已停止使用，清理待重试”，不能显示成功。重试只允许原授权范围与原确认集合，禁止扩大删除范围。

**粒度**：来源用稳定 item/receipt/locator 加陈述片段，不能把整轮当一个事实。新导入建议保存不可变陈述定位和规范化摘要，不复制整条消息。若同一片段支持多项事实，需另加谓词或成员标识；不能简单放宽旧屏障。撤销来源与用户遗忘不同：后者即使有其他证据也不能从旧材料自动重建。用户若要以后也不再学习该主题，单独保存主题禁学规则；取消禁学不自动恢复历史正文。

## 5. 数据模型及一致性（增量设计）

保留 `MemoryRecord.id` 作为物理 ID，`revision` 作为同一记录的版本。以下是逻辑结构，不要求新建六张主表。现有严格 schema 需显式演进，不能把新字段直接发给旧接口。

| 对象 | 字段与约束 |
|---|---|
| 事实标识 `FactKey` | `owner + agent + conversation/task/handoff + canonicalProject + branch/condition + subject + predicate + member?`。缺省范围要有明确编码，避免 NULL 绕过唯一性。单值键不含 value；多值键含规范成员。不同可见范围不自动合并。 |
| 记忆 `MemoryRecord` | 复用 `id, revision, content, type, authority, sources, observedAt, validFrom, validTo, expiresAt, supersedes, agentContext`；新增可选 `factKey, normalizedValue, changeKind, bindingId`。状态由时间和现有标记计算，避免独立维护两个状态源。 |
| 证据绑定 `Binding` | `bindingId, sourceGrantId, projectId, threadId, turnId, itemId, statementId, sourceDigest, observedAt, trust, role, memoryId, revision`。role 区分支持、反证、已纠正。索引 `(sourceGrantId, statementId)` 支持撤权反查。 |
| 候选 `Candidate` | `candidateId, candidateRevision, proposedAction, factKey, targetId?, targetRevision?, targetFingerprint?, evidenceRefs, reason, status`。终态保留最少的重放标识，清理过期负载。 |
| 操作 `Operation` | 唯一 `(principal, scope, action, clientRequestId)`，保存请求摘要、预期版本、影响 ID、阶段、重试时间和错误码；同键异参拒绝。审计日志不存原文。 |
| 屏障与拒绝 `Barrier / Suppression` | 分别记录强制遗忘和弱拒绝；作用域、目标 ID、内容/陈述摘要、操作 ID、策略版本。低熵值可用带密钥摘要，升级或轮换期间必须兼容旧屏障。 |

**提交伪代码（建议在 Manager 内实现，不要在调用方重复获取同一写锁）**：

```text
生成候选、查找可能目标、人工确认                # 慢操作在锁外
由写入所有者串行执行：
  校验当前授权、请求身份；同请求同参数只返回仍可见的回执
  重读候选、证据版本、遗忘屏障、当前事实键和目标修订
  若无目标但已有当前值，或目标不再是当前版本：返回冲突，重新决策
  持久化 prepared（稳定的新 ID、旧 ID 与修订、影响集合）
  写标准记录；替代时补旧标记；记录 canonical_committed
  失效旧投影、摘要与缓存；登记待重建任务；写候选终态和回执
退出后异步修复可重建投影；擦除须等待清理核验才标为完成
```

现有进程内队列不是分布式锁。保持 Manager 单写；发生崩溃时在提供相关键的召回前核对 prepared 操作。新记录已存在则比对操作 ID、目标和内容摘要；若旧记录已被别人修订，隔离冲突，不盲补退役标记。索引事件按 `(id, revision)` 去重，迟到事件不能越过屏障。若以后迁到多写者数据库，才考虑在同一事务维护 `fact_head(scope_key, fact_key, current_id, generation)` 唯一行、版本表和 outbox；不要让可重建的 SQLite 索引承担唯一事实源职责。

**项目隔离的特殊要求**：[现有 Agent 共享判断](../kun/src/memory/agent-memory-scope.ts)中共享项目、原会话等是可选放行条件，不是“会话且项目”。新 Code 绑定必须在列表、详情、证据、历史、检索、缓存及降级路径加交集检查。未升级读端不能识别新限制时，禁止写入能被旧端当普通偏好读取的记录。先用能力协商做发布门禁，存量无可靠键的记录只读兼容，不批量猜键合并。

## 6. HTTP 契约

### 已有，可直接复用

[普通路由](../kun/src/server/routes/register-resource-routes.ts) · [参数校验](../kun/src/server/routes/memory.ts) · [生命周期契约](../kun/src/contracts/memory-lifecycle.ts) · [Agent 路由](../kun/src/server/routes/register-agent-identity-routes.ts)

| 操作 | 普通记忆 `/v1/memory` | Agent `/v1/agents/:agentId` |
|---|---|---|
| 创建、查看 | 根路径 POST / GET，`GET /:id/history`，`POST /context/preview` | `POST /memories` 带 `clientRequestId, conversationId`；`GET /memories`、`GET /memories/:id`、`GET /memories/:id/history` |
| 审批 | `GET /distillation`、`POST /distillation/:id/decision` | `GET /memory-candidates`、`POST /memory-candidates/:id/decision`、`POST /memory-candidates/batch-decision` |
| 变更 | `PATCH /:id` 带 `expectedRevision`；替代用根路径 POST 带 `supersedes, supersedesExpectedRevision` | `PATCH /memories/:id` 带 `clientRequestId, expectedFingerprint`；有目标候选批准时同时校验候选修订及目标指纹 |
| 生命周期 | `POST /:id/lifecycle`；`DELETE /:id?expected_revision=N` 表示遗忘而非擦除 | 同一 PATCH 使用 `disabled`、`forget`、`rollbackRevision` 或 `erase + eraseConfirmation`；不可逆操作不得混入内容编辑 |

普通工作区示例（路径及 ID 为示例，实际请求需认证）：

```http
PATCH /v1/memory/mem_a?workspace=%2Fproject
Content-Type: application/json

{"expectedRevision":3,"content":"该项目默认使用 pnpm"}
```

若已成功到修订 4，用户明确要求永久擦除，重新读取并确认后才发送：

```http
POST /v1/memory/mem_a/lifecycle?workspace=%2Fproject
Content-Type: application/json

{"action":"erase","expectedRevision":4,"confirmation":{"memoryId":"mem_a","irreversible":true}}
```

Agent 有目标候选的批准示例（指纹用实际读到的目标指纹替换，修订 7 属于候选，不是目标）：

```http
POST /v1/agents/kun/memory-candidates/c_17/decision
Content-Type: application/json

{"clientRequestId":"approve-17-1","decision":"allow","expectedRevision":7,"expectedTargetFingerprint":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}
```

普通生命周期路径缺参返回校验错误、不可见返回 404、版本冲突返回 409、清理未完成返回 503。冲突时刷新并重新展示差异，不能替换成最新修订后自动重试。普通创建没有通用的客户端幂等键，不能把超时当失败直接重复 POST。Agent 的批量审批逐项处理，不是全有或全无的事务。

### 建议新增：只补 Code 来源和操作可见性

以下路径尚未实现。前缀为 `/v1/agents/:agentId`；由宿主解析身份与授权，拒绝客户端直接提交可信证据、项目根或执行权限。

| 路由 | 输入与结果 |
|---|---|
| `POST /memory-imports` | `{clientRequestId, conversationId, projectId, threadIds, mode:"review"}` → `202 {operationId, status:"queued"}`。拒绝空选择、越权和不匹配的项目。 |
| `GET /memory-operations/:id` | 经授权返回 `status, scanned, proposed, skippedByReason, conflicts, cleanupPending, retryable`；不返回对话原文。 |
| `POST /memory-imports/:id/revoke` | `{clientRequestId, expectedRevision}` → 先冻结来源，再解绑、评估剩余支持并重建摘要。不会删除 Code 原文。 |
| `POST /memories/:id/impact-preview` | `{action, extent:"record_and_descendants" 或 "fact_chain"}` → 当前有权查看的影响范围、短期确认令牌；无法授权完整范围则拒绝，不泄露其他域。 |
| `POST /memory-operations/confirm` | `{clientRequestId, previewToken, confirmation}` → 绑定主体、动作、ID 集合、各版本及过期时间；影响变化返回 409。整链擦除逐目标满足原有不可逆确认，不能用预览代替同意。 |

第一版导入只产生候选，复用已有审批展示；在审批服务增加 Code 来源复核和键冲突判断。不要直接把 `reinforce`、`invalidate` 送进现有“有目标就替代”的分支；暂不支持的操作保留待审或交由手工修订。同请求同参重试返回相同操作 ID，不重放已删除的正文。异步状态区分 `queued / running / review_ready / cleanup_pending / succeeded / conflicted / failed`，有待审建议不等于已写入。

## 7. 上线与验收

**第一阶段：先验证不会记错、串域或删不掉。** 只开放私聊手选已完成任务；项目绑定、候选差异、确认、冲突、来源撤销、遗忘和清理回执一起交付。无法做项目交集校验时，只允许临时预览，不保存。第二阶段才开按项目增量扫描、到期计划和自动补证；模型升级先离线回放，不重置拒绝与屏障。回退时关闭新采集，不关闭读取保护和清理任务。

| 故障或场景 | 必须观察到的结果 |
|---|---|
| 同一批请求、同一消息换措辞、两次无目标并发批准 | 不重复创建；同键最多一个有效值，另一个补证或冲突 |
| 用户先改、旧候选随后批准；来源在预览后变动 | 原纠错保留，旧候选不写；提供重新审核入口 |
| A→B→C 多次替代、未来生效、过期、否定无新值 | 生效边界前后分别验证；无值时不回退到旧值 |
| 同一条消息含两项事实；共享摘要引用两项 | 遗忘一项后，另一项仍可查；旧摘要立即停止使用，新摘要只含允许的内容 |
| 来源撤权、项目切换、跨 Agent、文件回退和缓存命中 | 搜索、分页、按 ID、历史、证据、最终提示均不泄漏，也不占用授权结果的名额 |
| 拒绝后重扫、模型换版、已遗忘来源改写、在途结果迟到 | 同证据不重新弹出或落库；不承诺仅凭摘要识别全新来源同义表达 |
| 新记录已落盘旧标记未写、提交后回执丢失、索引乱序 | 重启修复或隔离，既不双活也不重复新增 |
| 擦除时 WAL 忙、投影失败、Room 回执清理中断 | 不再召回；保持待清理，原请求恢复后核查 JSON、索引、候选、回执，原会话保持不变 |

监控按版本和来源类型分组：重复创建率、人工纠错后旧值注入率、跨域命中数、遗忘后旧来源复活数、过期待审量、最老待清理时长、检索 P95。分母分别以已批准创建、纠错后相关查询等定义；缺样本标为未知。跨域、遗忘后复活、锁定值静默覆盖在验收集上必须为零；线上出现即暂停相应自动写入并核查。日志只记受控 ID、版本、耗时和原因码。

**已做验证**：本次调研在上述基线使用临时夹具执行 14 个 Vitest 文件，122 项通过，3 项因文件系统不区分大小写跳过（file / fts / fallback 的混合大小写分页顺序）。覆盖[生命周期](../kun/src/memory/memory-lifecycle.test.ts)、[候选并发](../kun/src/memory/memory-distillation-concurrency.test.ts)、[Agent 审批](../kun/src/agents/agent-memory-candidates.test.ts)、[作用域](../kun/src/agents/agent-memory-scope.test.ts)、[投影清理失败](../kun/src/adapters/hybrid/hybrid-memory-erasure.test.ts)、[Room 回执](../kun/src/rooms/room-memory-erasure.test.ts)和[Manager 往返](../kun/src/manager/agent-memory-roundtrip.test.ts)等。这是现有能力的验证，不是新增导入、整链预览或故障矩阵全部通过的证明。未读取真实用户会话，未做生产流量压测。
