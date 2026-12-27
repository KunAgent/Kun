# Kun 长期记忆：回归与复测

本次验证使用临时目录、合成记忆和模拟时钟。旧记录仍按原格式读取，首次启用时间线时才按条转换为 Markdown；检索索引可以重建。使用说明见[记忆生效时间线](memory-timeline.zh-CN.md)。

## 复审新增的七个场景

- [删除与中断恢复](../kun/src/memory/memory-deletion-recovery.test.ts)：① 对三层派生链分别模拟单次读取错误、损坏、缺失和旧版不完整回执。检查首次失败不签发成功回执，重试覆盖全链，重启重建后不召回，不扩大到无关记录、其他工作区或后来编辑的记录。② 待审 Markdown 清理失败可重试或重启恢复，保留确认版本共用的正文。
- [生效值与时间线](../kun/src/memory/memory-effective-values.test.ts)：③ 独立同文记录可撤销预约，不能借写入重新捕获；④ 快照回滚恢复完整有效期；⑤ 显式键在值相同后只召回一条，重新分歧时再次阻断；⑥ 秒和毫秒时间戳在起止、过期边界结果相同；⑦ 已撤销目标的旧恢复提案不可接受，可另行主动恢复。[桌面交互](../src/renderer/src/components/memory/MemoryTimeline.test.ts)另查隐藏正文时按 ID 撤销和过时提案按钮。

## 七个原始复现场景

文件和 SQLite 混合后端分别验证以下行为。测试检查实际返回结果，而不只检查程序是否报错。

| 优先级 | 场景 | 验收结果 | 主要回归入口 |
| --- | --- | --- | --- |
| P0 | 仅授权工作区、库中另有个人记忆 | Agent 列表不列出个人记录，按 ID 和历史时间也不能读。另测仅个人、仅项目、空授权及请求收窄 | [回合](../kun/src/loop/agent-loop-room-memory.test.ts) · [Manager](../kun/src/manager/memory-search-manager.test.ts) |
| P0 | 先普通编辑再变更时间线，随后遗忘 | 首次、不同调用 ID 重试、重启后重试均只拿到相同操作回执，不含正文、历史、证据或原因 | [工具宿主](../kun/src/adapters/tool/memory-receipt-restart.test.ts) |
| P0 | 旧正文缺失，当前值仍可读 | 身份与清单可信时可禁用、遗忘和确认擦除；重启和重建后不再召回。清单或身份不可信时不猜测删除 | [损坏与中断](../kun/src/memory/memory-timeline-damage.test.ts) |
| P1 | 分片间切换生效值，但修订号不变 | 无令牌或令牌不符时拒绝续读，要求从头读，不拼接两个版本 | [分片](../kun/src/adapters/tool/memory-read-tools.test.ts) |
| P1 | 首次转换写完基线后中断，又发生普通编辑 | 验证连续历史后按最新版本重新准备；同一操作重试结果为 `replay` | [时间线](../kun/src/memory/memory-timeline.test.ts) |
| P1 | 待审提案与后来遗忘的内容相同 | 隐藏待审正文和原因，拒绝接受，允许拒绝并清理，原值仍可用 | [时间线](../kun/src/memory/memory-timeline.test.ts) · [桌面](../src/renderer/src/components/memory/MemoryTimeline.test.ts) |
| P1 | 单条提炼事实附带证据元数据 | 经审阅写入的 `reference/fact` 可进时间线；不对多来源记忆汇总放宽限制 | [提炼与冲突](../kun/src/memory/memory-fact-identity.test.ts) |

## P2：事实识别与检索

同一作用域、同一事实按当前生效值比较。明确键或受支持的中英文单值句式可以识别等义和冲突；仅仅属于同一主题不够。提炼批准时再检查，避免等待审批期间新增记录造成重复。冲突时不自动选择某个值，也不删除原件。诊断只显示计数和评分，不回显被排除的正文。

[开发集复测](../kun/src/memory/memory-development-recall.test.ts)使用 44 条合成记录，固定时钟 2026-09-09 UTC，每题最多 5 条，2,000 字符预算。仅计 40 道开发题；两种后端返回的 ID 和顺序相同，并验证 SQLite 实际使用 FTS5。

| 指标 | 改动前评审记录 | 本次复测 |
| --- | ---: | ---: |
| 有目标且至少命中一条 | 13/36 | 35/36 |
| 正例逐题平均 Recall@5 | 34.26% | 97.22% |
| 正例逐题平均返回精度 | 35.42% | 76.39% |
| 精确词、改写、跨语言命中 | 4/4、1/6、0/8 | 4/4、5/6、8/8 |
| 应当为空且实际为空 | 4/4 | 4/4 |
| 选入明确标注的干扰项（次） | 1 | 0 |

召回率分母是该题全部正确目标数，返回精度分母是实际返回条数，正例空返回记 0。未选入明确标注的干扰项不代表其他返回项都正确。这是用于开发本地概念规则的小样本，不是留出集成绩、任意语义理解能力或线上问答准确率。

## P3：时间、升级与规模

- [12 个月回放](../kun/src/memory/memory-longitudinal-evaluation.test.ts)检查实际对话上下文，包含临时覆盖、预定切换、时钟回退、追溯更正及撤销、权限、遗忘、重启与重建。用无版本及 v2 JSON 验证读旧写新，未知字段、未来格式和截断数据不能被同 ID 重试覆盖。
- [SQLite v2 / v3 → v4](../kun/src/adapters/hybrid/hybrid-memory-store.test.ts)分别还原缺少事实键的旧表和保留原始时间字符串的索引。升级后可跨语言召回和排除冲突；v3 已有的有效期和过期时间重新投影为 UTC 毫秒，正本逐字节不变。
- [万条库](../kun/src/memory/memory-longitudinal-scale.test.ts)在文件名排序的第 1、5,000、5,001、10,000 条查询唯一标识。两后端各 4/4 命中，均排名第一。此前文件路径漏掉后两条。本次本机四次查询范围为文件 539–622 ms、SQLite 62–88 ms，SQLite 首次建索引约 11 秒。仅是单轮观测，不是性能承诺或全库召回率。

## 如何复跑

在仓库根使用 Bash、已安装的开发依赖和与 Node ABI 匹配且支持 FTS5 的 `better-sqlite3`。不需要模型、密钥或个人库。规模测试须显式开启；[细节及单独命令](memory-longitudinal-evaluation.en.md)。

```bash
(
  cd kun || exit 1
  KUN_VITEST_ISOLATE=1 KUN_MEMORY_SCALE=strict ./node_modules/.bin/vitest run --maxWorkers=1 \
    src/memory/ src/adapters/hybrid/hybrid-memory- src/adapters/tool/memory- \
    src/manager/*memory*.test.ts src/server/memory-{managed-runtime,timeline}.integration.test.ts \
    src/server/routes/memory- src/loop/{agent-loop-room-memory,agent-loop-memory-distillation,memory-instructions,turn-context-resolver,tool-context-factory}.test.ts \
    src/prompt/kun-system-prompt.test.ts src/agents/*memory*.test.ts src/contracts/memory-distillation-runtime.test.ts \
    src/remote/agents/memory/ src/rooms/room-memory-erasure.test.ts
)
./node_modules/.bin/vitest run --maxWorkers=1 src/renderer/src/components/memory/ \
  src/renderer/src/components/settings-section-memory src/renderer/src/agent/kun-runtime-memory- \
  src/main/ipc/app-ipc-schemas-memory- src/shared/memory-import-export.test.ts src/shared/project-memory-interoperability.test.ts
```

本次本地 Node 25.2.1：运行时 75 组 717 项通过，3 项大小写敏感分页测试因文件系统限制跳过；桌面 18 组 110 项通过。运行时完整类型检查、桌面记忆相关 48 文件类型检查和项目定向检查通过。没有执行物理断电、旧版本混写、正式安装包、真实模型或用户数据迁移测试。旧程序不可与新程序共写时间线目录。
