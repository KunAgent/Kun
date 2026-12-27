# Kun 稳定性回归与原生存储离线演练

**结论：可以重复运行离线验收，不能据此启用生产迁移。** 桌面和 CLI 仍按原协议启动 Manager。`native/service-manager/storage` 是单独构建的候选存储，不是已发布的 `kun-service-manager`，不接管用户目录。不要删除 `manager-entry.js`，不要把演练目录设置为应用数据目录。

## 复跑

在仓库根目录，使用 Node ≥22.19、与 Node ABI 匹配的根目录及 `kun` 依赖、Rust ≥1.89（含 rustfmt、Clippy）、C 工具链。Rust 依赖以 `native/service-manager/storage/Cargo.lock` 为准；验收使用 `--locked --offline`，需预先备好目标平台的 Cargo 缓存。用本机临时磁盘，预留数 GiB 空间。压测不要和其他重负载共跑。

```sh
# 完整的本地检查入口。省略 --stress 可运行较小的冒烟样本。
OUT=$(mktemp -d)
npm run --silent verify:stability -- --stress > "$OUT/report.json" 2> "$OUT/checks.log"
# 检查退出码、顶层 ok、skipped、kun.skipped、desktop.skipped 和日志；不要只看最后一项。
```

分开定位问题：

```sh
npm run --silent benchmark:stability -- --stress --runs=3
npm run --silent test:storage-contract
npm run --silent benchmark:storage-pages -- --stress
cd native/service-manager/storage
cargo test --locked --offline
cargo run --release --locked --offline --example scale -- --stress
cargo run --release --locked --offline --example crash -- 1000
```

统一脚本还执行行数、主进程依赖、ESLint、两套 TypeScript 类型检查、相关 Vitest 套件、`cargo fmt --check` 和 Clippy。它不安装依赖、不打包、不激活候选库。压力模式要求三轮分页加速中位数 ≥100×，不支持 UDS 的平台不能以跳过该项的方式通过压力验收。Windows Named Pipe 还需独立验证。

## 运行时修复与回归范围

| 范围 | 核心行为 | 主要验证位置 |
| --- | --- | --- |
| P0-01～04 | 新进程运行各负载；排空 MCP stderr、诊断只留尾部；处理 Bash、LSP 和远程流错误，输出写入尊重背压并保留磁盘余量 | `scripts/benchmarks/stability*.mjs`、`kun/src/adapters/tool/`、`src/main/remote/` |
| P0-05～08 | 超时和取消回收 Harness，区分繁忙、探测失败与退出，限制重复重启；租约和提交预留在异常路径也要安全收尾 | `kun/src/session/`、`kun/src/runtime/{pi,codex}/`、`src/main/kun-runtime-supervisor.test.ts`、`kun/src/manager/` |
| P0-09～10 | 防止并发更新覆盖元数据，缓存命中不重新序列化完整历史 | `kun/src/adapters/{file,hybrid}/` |
| P0-11～14 | 窗口重载、崩溃时回收 SSE；按游标解析；释放 PTY 配额；未知致命异常受控退出 | `src/main/runtime-sse-ipc.test.ts`、`src/main/runtime/sse-frame-scanner.test.ts`、`src/main/terminal/`、`kun/src/cli/serve-crash-handlers.test.ts` |

## 本机对照样本

2026-12-24，macOS arm64，Node v25.2.1、Rust 1.97.1。基线为从 `59efc0f08` 导出的代码与同机夹具；新样本为相同 HEAD 上的未提交工作树，不等同于该提交。压测时应记录 `runtime.bundleSha256`、环境和各次原始值；不要只用 HEAD 判断工作树相同。压力入口 17 项通过，Kun 2,090 项通过、23 项跳过，桌面 531 项通过、1 项跳过，Rust 46 项通过。它是针对性验收，不是全仓所有平台零跳过。另在同一台 Mac 运行 x86_64 目标，46 项 Rust 测试通过，10 次强杀后 35 笔已观察确认的写入都能找回；这不等于独立 Intel 机器或其他操作系统验证。

另跑 Kun 完整回归：在 `kun` 目录完成构建，保证无其他进程同时改写 `dist`，运行 `VITEST_MAX_WORKERS=3 npm test`。脚本测试 24 项通过；常规 Vitest 14,575 项通过、33 项跳过；独立大历史测试 1 项通过。测试前后 `dist` 下 JS 文件汇总摘要相同。真实 PTY 4 项均执行，需配备 Node ≥26.4 的渲染解释器。这些套件与专项验收有重叠，不累加。

强制历史压缩从修复尾部到替换完成均阻止追加插队；后台扫描仍允许并发追加并在发布前复核。终端丢弃过期补全建议，单击不再触发拖选复制。PTY 测试用 `KUN_TUI_SYSTEM_CLIPBOARD=0` 禁用系统复制工具，仅在模拟终端核对 OSC 52；该变量不禁止真实终端自行处理 OSC 52。

运行时夹具包摘要前 16 位：基线 `0a6739eef44e9056`，复跑 `479d6ba2859f380f`。

| 对照（每个负载 3 次） | 旧样本 | 当前样本 |
| --- | ---: | ---: |
| MCP 先输出 10 MiB stderr 再回复 | 3/3 超时 | 3/3 应答，诊断尾部 16 KiB |
| 8,192 项历史，缓存命中 P95 的中位数 | 3.552 ms | 0.0190 ms |
| 500 MiB 输出累积器，独立进程峰值 RSS 中位数 | 781.53 MiB | 233.69 MiB |
| 同一输出累积器，进程 CPU 时间中位数 | 2,480 ms | 2,382 ms |

输出按字节计数和摘要回读，不能靠截断全文换取内存下降。TS 续租基准改为复用实际延迟合并路径，旧版每次物化快照的数据不作横比。当前 TS 路径 256 活跃 Turn 下，三轮续租响应 P95 中位数 26.28 ms；这是现有 Manager 的响应延迟，不是下表 Rust 候选库的事务确认耗时。以上不代表整体进程树内存、功耗或故障率。

### SQLite 与分页

| 演练项目 | 本机结果 | 验收依据 |
| --- | ---: | --- |
| 50 万项、每页 50、顺序读完 10,000 页 | P95 0.055 ms | ≤5 ms，逐条核对 ID 和内容长度 |
| 2 万线程首页 | P95 0.050 ms | ≤50 ms，核对顺序 |
| 256 租约 × 100 轮 | 单次确认 P99 11.057 ms，整轮 P99 13.674 ms | 两者均 ≤20 ms |
| 1,000 次强杀写入进程 | 已观察确认 4,020 笔，丢失 0，完整性失败 0 | 每次重开校验回执、内容、序号、持有者、Runtime 代际、提交预留和外键；另有 3,699 笔在确认观察点之后提交，不算重复执行 |
| 10 万项历史，连续读 100 页 | 三轮 171.03×、165.08×、178.95×，中位数 171.03× | 每轮 5,000 项、3,287,800 字节，逐页对比完整返回并验证 8 个范围查询 |

分页对照为未置顶、无实时覆盖的固定导出。旧侧使用 FileSessionStore 的常规缓存预算，索引超出 16 MiB，不能常驻；新侧包含 HTTP/UDS、Rust 查询及 TS 返回投影。它不含应用冷启动、导入耗时或渲染。**171.03× 是这个分页场景的速度比，不是稳定性倍数。** 强杀是进程故障；SQLite `max_page_count` 触发的 `SQLITE_FULL` 是独立失败测试。二者均不能替代真实断电、设备 I/O 故障或长期运行验证。

## 候选库的安全边界

- `storage-contract.mjs` 在隔离临时目录生成合成数据，使用现有 TypeScript 存储实现、Rust 导入及 TypeScript 反向解析。样本中 45 个源文件逐字节不变，14 项逻辑结果一致。验证了消息、用量、快照、附件与产物，以及重复请求的回执。四个关闭的 SQLite 域（Rooms、笔记、同步、Memory 索引）是校验后的副本，不代表其写入 API 已原生化。
- `storage-manager.mjs` 通过 `ServiceManagerState` 注册、获取、释放并注销，生成排空的 V5 状态。Rust 导入后复用实例名并重开写入器，线程令牌从原下限 2 递增到 3、4，资源令牌从 3 递增到 4、5；两份旧凭据续租均失败。重复通知和已退出的宿主通知被拒绝，新序号可以继续。
- 宿主休眠、周期采样中断和重启分别有测试。Rust 将时钟证据、心跳、租约和提交预留的调整放在同一事务，过期的期限不因唤醒而复活。TS 和 Rust 均覆盖自动恢复后桌面重启补发通知的场景，避免重复延长 20 秒。离线测试不等同于系统休眠实测。
- 导入按清单决定元数据优先级，发布前复核外部文件内容。仅对已关闭、独立复制的四个域使用不可变只读连接，拒绝额外的 WAL、SHM 或回滚日志。**主库不能用这个模式**，因为已确认的写入可能还在 WAL。写入器校验目录标记、锁文件与主库身份，检测到异常就停止写入；不要复制目录或重建锁来接管候选库。
- Memory 正本与搜索索引分开核对。样本覆盖 3 条正本、3 个遗忘屏障、2 个已擦除对象、1 份擦除凭据、1 条关系。缺失凭据、错绑或过期搜索条目会阻止演练成功。原始文档回读只用于合成测试，不是绕过访问权限的查询接口。
- 历史分支保留描述符、已完成/未完成的请求和删除标记。导入器不解析外部路径、不打开源会话。夹具先移走 Codex、OpenCode 合成源，恢复后再放回并用原 TS 接口读页；另有 Claude Code 格式和跨线程错绑测试。外部历史分支在候选库中只读，不能领取执行租约。
- 独立写线程使用 WAL、`synchronous=FULL`、外键和有界队列（512 项、32 MiB、每批最多 64 项）。同一租约保持顺序，外层事务提交后才确认。请求结果未知时按原 ID 查回执，不把重试当作重新执行外部工具的许可。
- 仅接受静止、已授权的离线导出。要求 `threads/`，可选 `attachments/`、`artifacts/`、`domains/`、`memory/`、`history-references/`、已排空的 `manager-state.json`。未知布局、活动租约、未排空状态、未解决引用或空间不足均应停止，不通过删除未知文件绕过检查。自动验收不需要个人数据。
- 手动演练仅在已有独立导出且获授权时使用 `cargo run --locked --offline --example rehearse -- <离线导出> <全新私有目录>`（在 storage 目录执行）。目标必须在源目录之外，不得覆盖已有目录。`import.partial`、`.kun-native-store` 和 `writer.lock` 属于候选目录；不要清理标记或用旧客户端打开它。遇到失败保留现场，修复输入问题后换全新目录重跑。八个中断点分别覆盖重试及发布前后状态。**候选库没有激活入口，回退是停用演练而非回写旧库。**

## 上线前仍需满足

1. Linux、Windows 和 macOS 的真实构建、安装、旧客户端共存与恢复验证，尤其是 Windows 文件所有权、Named Pipe 与 ACL。验证依赖缓存、签名和最低可用回退版本。
2. Rust Manager 补齐 `kun/src/manager/manager-capabilities.ts` 的全部 27 项能力与实际调用契约，验证活跃实例迁移、发现、授权、异常恢复和单写者隔离。离线租约和分页演练不是线上接管。历史回退、线程删除、Graph、自定义 `sqlitePath` 和各独立域的写入也需逐项验证，不能通过省略导出来满足验收。
3. 用经授权的历史副本及真实多客户端负载验证迁移、异常断电、重复副作用防护；确认至少一个可继续读写同一新库的稳定恢复版本；完成至少两个兼容发布周期的迁移验证后才能删除旧 Manager。不得双写或让旧版本误打开新库。
4. 以相同负载、观察时间和故障定义比较每单位工作量的故障率及区间；核验 10 小时漂移、冷启、Manager + Runtime 及完整进程树的内存、CPU、磁盘写入。当前不能断言满足 10–15 MiB 常驻预算、全应用资源不增或稳定性提升 100 倍。
5. 完成上线前置条件后，再验证全链路 SSE/IPC 背压、渲染增量更新、Provider 退避和 ADE/Room 并发；这里的局部回归不代替这些端到端验证。
