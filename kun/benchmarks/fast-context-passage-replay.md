# Fast Context：固定五条证据的全仓检索实验

验收没有改变：同任务下一模型步首次读取的文件和行范围必须被前五条之一命中。原基线漏 116/234 页；100× 更少漏检要求漏 ≤1，即命中 ≥233。该指标不等于任务答案正确率。没有调用模型，没有通过扩大答案区间计分。

| 每页最多五条，表内为命中页数 | 开发 53 页 | 主对照 234 页 | 早期独立父会话 277 页 | 较晚 7 页 |
|---|---:|---:|---:|---:|
| 原基线：每文件先两行 | 19 | 118 | 94 | 2 |
| 同页每文件先一行（已接入 ranked grep） | 22 | 123 | 117 | 2 |
| 复用同轮其他查询的一条匹配 | 22 | 125 | 103 | 2 |
| 只用全仓 BM25 代码段 | 2 | 31 | 32 | 0 |
| 用 BM25 补同轮重复文件的一个位置 | 21 | 125 | 108 | 2 |
| 按查询间一致性排序、先覆盖不同文件 | 26 | 129 | 139 | 2 |
| 再用历史父会话源行补第五位（仅离线） | 25 | 129 | 141 | 2 |
| 历史训练的排序器：仅复用同轮 grep 行 | 27 | 144 | 153 | 2 |
| 排序器 + 路径取行和全仓代码段 | 26 | 146 | 156 | 2 |
| 再沿相对 import 双向找邻接文件 | 27 | 145 | 156 | 2 |
| 改用本子任务先前线索、优先路径和第二个实际行锚点 | 29 | 146 | 161 | 4 |

**选择。** 不增加检索或输出预算的同页改动已接在两个 Fast Context grep 后端共同的分页后出口。它在主对照新增 8 页、丢失 3 页，在归档集新增 23 页、丢失 0 页；同文件内顺序、页成员、截断及普通 grep 保持不变。其他策略是跨调用的任务级证据视图，不冒充单条 grep 的响应，也没有接入线上。

**全仓代码段。** 在每个时间窗之前固定 Git 提交。按每段 24 行建 SQLite FTS5/BM25 索引，将路径和正文分列、拆分标识符，用少量固定中英术语映射；对最多 50 个候选段选具体源行，按文件去重。主对照快照含 13,840 个符合条件的文件、99,894 段，临时索引约 258 MB；来源限于脚本列出的代码/文本格式及 ≤256 KiB 的普通文件，忽略二进制、压缩资源与 npm 锁文件。额外的候选行必须在同一位置与历史读取的文本吻合。单靠全仓匹配不如复用原查询。

**训练与验证。** 用 2026-09-01 UTC 之前的 484 页、158 个父会话拟合线性排序；训练时排除在后续窗口出现的父会话，不记文件名、任务 ID 或父会话 ID。输入只含排名、跨查询命中次数、名称词重合、文件类型和候选行号等特征，不含后来的读取。扩展版增加最多 8 个路径锚点、12 个全仓候选及两个来源特征；展示仍最多五行。固定基线的主对照新增 32 页、丢失 4 页，漏检从 116 降到 88。按父会话自举，配对命中率增益 95% 区间 +6.74 至 +17.70 个百分点。此处“独立”指训练与验证父会话不重叠，不代表从未查看过评估结果：主对照已被多轮探索使用；旧版日志分布也不同。7 页只有一个父会话，不足以确认泛化。

**两个扩展对照。** import 图只用固定快照中的 JS/TS 相对导入；从前 12 个种子查最多 16 个一跳邻居，找不到真实锚点不展示。它把主对照的候选覆盖从 169 页推到 171 页，但前五命中从 146 降到 145，不接入默认路径。上下文版不用 import 图或父会话记录：只用当前子任务有权看到的路径提示、覆盖全部页任务的已完成 grep/glob、以及同文件相距至少 32 行的第二个实际 grep 命中；剔除该子会话已读文件，展示仍为最多五行。其 88 页漏检中，**41 页候选里没有可计分的行，47 页有但没进前五**（候选上限 193，实际 146）。相对固定基线少漏 28/116，即 24.1%，约 1.32×；差 87 个实际命中才到 233。该版的配对命中率增益 95% 区间为 +7.11 至 +16.46 个百分点。此前表中的 7 页仅一个父会话；另从 15:32 至 16:13 UTC 排除所有旧父会话和本研究会话，所得 3 页也只有一个新的父会话：上下文版与基线均为 2/3。两个窗口不合并，不声称证实了 100×。

归档验证选 2026-09-01 至 10-17 的早期未标记排序模式的 grep 首页，整组排除后续窗口出现过的父会话。旧日志压缩了部分事件，但保留调用/结果 ID 和模型步标记：只恢复闭合的调用批次，任何冲突即排除，不用工具时间戳推断并行调用的先后。在仍保留完整事件的对照上核对了 2,320 个调用的步编号；在归档窗口最终得到 86 个父会话、277 页，不并入原 234 页的分母。

**来源审计是上界，不是实测命中。** 合格同轮 grep 行中任意选一行，至多 180/234。混入目前的全仓段落候选提高到 192/234。对只保留每文件一个锚点的扩展训练排序器，实际候选上限是 169/234；即使排序完美也不足 233。为区分源码版本问题和排序问题，另用标签作诊断：允许从窗口前固定快照的任意路径、任意行选取，可与同轮行合计覆盖 224 页；用子会话启动前时间邻近的主线提交近似历史工作树，可覆盖 228 页。对余下 6 页，同一子会话截至该步的 grep 能解释 3 页（这项宽松审计允许其他任务或同批次的查询），旧提交/其他分支解释 1 页，先前父会话源结果再解释 1 页，1 页仍未复原。这个事后合计 233 **不是可部署策略、不是达到目标，也不是所有数据源的绝对上限**。Git 提交时间不证明实际检出的工作树，历史 dirty/untracked 内容可能缺失；父会话源结果只在离线消融中使用，未扩大运行时读取权限。

**验收为何受阻。** 主对照的 119 个子会话都有元数据日志；启动事件和元数据中均未找到能定位当时 checkout/checkpoint 的字段。当前配置的本地 GUI checkpoint 根目录未找到可用 manifest。对上述来源去掉运行时不传给子会话的父会话内容后，这份事后来源审计只解释到 **232/234**，且还用到了未经证实的 Git 版本。这不证明实时检索的理论极限；它解释的是为何不能拿今天的工作树、后来的读回包或父会话内容补成历史达标成绩。继续验收需要能对应历史调用、涵盖相关未提交文件的授权快照；前瞻验证应在独立的自然会话上于下一步读取前锁定前五个预测，并分别保留检测到的版本和计分标签。不默认采集用户源码。

## 多行召回与文件去重

本轮仍用同一批训练页、固定 Git 快照和五条结果预算。多行版复用每个已知文件最多 30 条实际 grep 匹配，并在最多 12 个候选文件的前 4,000 行定向查找，每文件新增最多 3 条快照行。文件名检索则从任务、查询和已有结果的文件名构造检索词，只匹配索引的路径列；返回的具体行仍须在历史读取的相同位置匹配文本。两者都不使用未来读结果生成候选。

| 方案 | 开发 53 页 | 主对照 234 页 | 归档 277 页 |
|---|---:|---:|---:|
| 上一轮最佳上下文版 | 29 | 146 | 161 |
| 多行候选直接混排 | 26 | 120 | 151 |
| 多行候选，每文件只留最高分一行 | 31 | 148 | 160 |
| 文件和文件内行分别打分 | 28 | 146 | 163 |
| 保留上下文版前四条，再补一条 | 29 | 147 | 164 |
| 多行候选加文件名召回，每文件只留最高分一行 | 31 | **149** | **164** |

最佳组合在主对照相对固定基线新增 38 页、丢失 7 页；漏检 116 → 85，减少 **26.7%**。配对增益按父会话自举的 95% 区间为 +7.52 至 +18.72 个百分点（相对 118 页的固定基线，不是相对 146 的比较）。较晚两个窗口分别为 4/7、2/3，与上一轮最佳相同。主对照已用于查看多种方案，因此 149 是探索性结果，不能当作独立确认。候选覆盖为 204/234：30 页没有正确候选，55 页有正确候选但没排入结果；即使在此候选池完美排序，也还差 29 页才能到 233。文件名检索提高了实测命中，但没有提高主对照候选覆盖。这组离线结果不包含下述运行时改动。

## 运行时接入

Fast Context 子任务的 grep 在原有 `matches` 之外返回独立的 `evidence_shortlist`（最多五个文件，每个文件一行）。运行时采用离线胜出方案的候选组织方式：从当前 grep 匹配扩展到文件内其他行，并使用现有文件索引按名称补充候选。在线使用有界的词项匹配排序，不加载离线模型，也不读取历史会话。补充检索最多检查 12 个文件（最多 4 个来自文件名检索），每个文件最多 128 KiB、4,000 行；没有可用索引时仍可使用当前匹配文件。候选须遵循查询路径、glob、读取授权和输出预算。非匹配代码行单独标注；普通 grep 的行为不变。离线的 149/234 不代表运行时命中率，线上效果尚未用独立样本验证。

## 复现

在仓库根目录运行。需要原工作区对应的本地 Kun 历史、指定的本地 Git 对象、Python 3.9+ 和 SQLite FTS5；不依赖网络。中间索引使用私有临时目录并在运行后删除。脚本只输出聚合数据。计时和 Git 分支历史审计随机器与可达引用而变。

```sh
export PYTHONHASHSEED=0
for f in dev holdout archive fresh; do python3 -B kun/scripts/fast-context-passage-replay.py "$f" --prior-lines; done
python3 -B kun/scripts/fast-context-chronological-ranker.py
python3 -B kun/scripts/fast-context-chronological-ranker.py --expanded
python3 -B kun/scripts/fast-context-chronological-ranker.py --imports
python3 -B kun/scripts/fast-context-chronological-ranker.py --contextual
python3 -B kun/scripts/fast-context-chronological-ranker.py --multi-anchor
python3 -B kun/scripts/fast-context-chronological-ranker.py --multi-anchor --sibling
python3 -B kun/scripts/fast-context-source-coverage.py
python3 -B kun/scripts/fast-context-two-stage-replay.py --train-plus-archive --locked-late
python3 -B -m unittest discover -s kun/scripts -p 'test_fast_context*.py'
```

## 两阶段去混杂凸线性 ListNet 与运行时回退修复

仍保持固定最多五条不重复文件锚点、零模型调用、父会话不重叠、不学习路径或 ID、不读取未来 `read`、以及快照锚点须在**精确行号与去空白文本上逐行一致**的验收口径。新增零第三方依赖脚本 `kun/scripts/fast-context-two-stage-replay.py`（Python 3.9+；安装 NumPy 时走等价浮点加速，单测验证与纯 Python 实现精度对齐至 `1e-6`），直接从不可变 Git 树读取流式对象，仅打印聚合统计。

### 核心方法变化

1. **解除 glob 截断与顶行锚点修正。** 旧脚本将 glob 路径截断在 `missing[:8]`，且路径锚点常落到文件深处；而在历史日志中仅靠 glob/hint 发现的首次读取绝大多数从第 1 行开始。主表同时报告 `first_nonempty` 与 `top_code`（前 40 行首个声明，回退首个非空行）两种路径锚点口径。
2. **两阶段零漂移训练与快照缺失因果去混杂。** `train`（484 页，2026-08）窗内代码库快速增长，仅靠快照可校验行打标会系统性压低新建文件。一阶段改为直接对精确读取标签 `f in target_paths` 拟合凸 L2 ListNet（正样本均匀目标分布）；所有依赖窗前固定快照的特征（正文 Okapi BM25、导出词项、前 80 行头词项、多分支全文覆盖、文件行数）对快照缺失文件按同页在库均值插补，并在拟合时加入低正则化（`0.5`）的 `absent_from_snap` 混杂项、**评估时严格置零**。
3. **文件内行排序与细粒度句法/分支特征。** 旧排序器忽略 grep 匹配文本并偏向前置行，易将锚点压在 `import` 上。二阶段行排序器与一阶段文件特征引入：细粒度声明角色（`export` 函数/类/常量是否匹配查询正则、局部声明、方法定义 vs 纯 `import`/注释）、多分支正则 `a|b|c` 命中分支数与页内逆文件频率（IFF）、匹配片段并集词项 IDF 重合、未读非测试调用扇出倒数、已读轨迹邻接度（仅 `step <= s`）、剔除单文件 `args.path`（实测命中率仅 3%–4%）对 `explicit_files` 的污染，以及 `sym_hint_lex`（将 `Priority scope:` 结构化文件提示对齐到任务正文显式路径的词法分布，弥补 `train` 中 `has_hints = 0/484` 的协变量偏移）。
4. **剔除共线反号与 `focal` 非对称特征（`clean_nf`，77 维）。** 仅基于 `train` 5 折 OOF 权重诊断，移除 5 个共线反号特征（`distinct_pats_ge2`、`grep_and_glob`、`pat_has_task_sym`、`log_win80`、`pri_grep_rr_max`）及 `in_focal`/`focal_unt_rr`，使同轮并行 `grep`/`glob` 调用保持置换等变性，并仅在锁定 `clean_nf + sym_hint_lex + l2=25.0`（`line_l2=18.0`）后一次性评估未触碰的 `fresh`（7 页，1 父会话）与 `later`（3 页，1 父会话）窗口（不合并）。
5. **严格受控召回扩展。** 主方案 `B2` 仅叠加任务正文裸文件名（`bare`）与低扇出符号定义表（`symdef`，定义文件数 `<= 4`）。

### 冻结脚本结果（`fast-context-two-stage-replay.py --train-plus-archive --locked-late`）

默认离线模型均仅用 `train`（484 页、158 个父会话）训练；`T+A` 为 `train + archive`（761 页、244 个父会话，均早于 `2026-10-17`）的训练集规模消融。`fresh` 与 `later` 各仅含 1 个父会话，单列不合并。

| 方案 / 轨道（每页最多 5 条） | 契约 | 训练 5 折 (484) | 开发 (53) | 归档 (277) | 主对照 (234，探索性) | 较晚 fresh (7) | 较晚 later (3) |
|---|---|---:|---:|---:|---:|---:|---:|
| 原基线：每文件先两行（`2pf`） | `single` | — | 19 | 94 | 118（漏 116） | 2 | 2 |
| 同页每文件先一行（`1pf`） | `single` | — | 22 | 117 | 123（漏 111） | 2 | 2 |
| 上一轮离线最佳（`--multi-anchor --sibling`） | `sub` | — | 31 | 164 | 149（漏 85） | 4 | 2 |
| 旧版运行时 shortlist 镜像（仅 grep 行） | `single` | — | 26 | 132 | 132 | 3 | 2 |
| 旧版运行时 shortlist 镜像（`+related_line` 精确文本） | `single` | — | 24 | 118 | 120 | 3 | 2 |
| 旧版运行时 shortlist 镜像（`+related_line` 仅坐标上界） | `single` | — | 24 | 127 | 124 | 3 | 2 |
| 新零 ML 运行时镜像 `rt_v1_single` | `single` | — | 29 | 136 | 143（`F=150`） | 3 | 2 |
| **新零 ML 运行时镜像 `rt_v2_prior_sub`（`decl40`，对应已接入代码）** | `prior_sub` | — | **31** | **156** | **150（`F=159`，漏 84）** | 3 | 2 |
| 新零 ML 运行时镜像 `rt_v2_prior_sub`（`top1`） | `prior_sub` | — | 31 | 158 | 150（`F=159`） | 3 | 2 |
| 新零 ML 镜像 `rt_v3_step_sub`（`decl40` / `top1`，未接入循环） | `sub` | — | 37 / 37 | 173 / 174 | 166 / 166（`F=175`） | 2 / 2 | 2 / 2 |
| 新零 ML 镜像 `rt_v4_step_ov`（`top1`，独立契约消融） | `ov` | — | 38 | 184 | 173（`F=183`） | 2 | 2 |
| Track A `A0_single_obs`（仅当前 grep 观测行） | `single` | 264 | 32 | 153 | 150（`+34/-2`，漏 84） | 3 | 2 |
| Track A `A1_single_bare_symdef` | `single` | 283 | 32 | 166 | 155（`+38/-1`，漏 79） | 4 | 2 |
| Track B `B0_prior_sub_obs`（仅先前步 `step < s`） | `prior_sub` | 284 | 32 | 168 | 159（`+42/-1`，漏 75） | 3 | 2 |
| Track B `B1_sub_obs`（`step <= s` 观测调用） | `sub` | 324 | 37 | 189 | 179（`+64/-3`，漏 55） | 4 | 2 |
| **Track B 主方案 `B2_sub_bare_symdef`（`first_nonempty`）** | `sub` | **335** | **38** | **194** | **179（`+66/-5`，漏 55，-52.6%）** | **5** | **2** |
| Track B 主方案 `B2`（`top_code` 前 40 行声明） | `sub` | 322 | 38 | 193 | 175（`+62/-5`，漏 59，-49.1%） | 5 | 2 |
| Track B 主方案 `B2`（`T+A` 761 页训练） | `sub` | — | 37 | — | 174（`+60/-4`，漏 60） | 6 | 2 |
| Track C `C0_ov_bare_symdef`（独立契约消融：`owners & ids`） | `ov` | 352 | 42 | 204 | 183（`+68/-3`，漏 51，-56.0%） | 5 | 2 |
| Track C `C1_any_bare_symdef`（独立契约消融：全子会话 `step <= s`） | `any` | 352 | 40 | 205 | 186（`+74/-6`，漏 48，-58.6%） | 2 | 2 |
| 窗前固定快照上界 `oracle(obs_sub + snap)` | `sub` 上界 | — | 50 | 260 | **227**（至少漏 7） | 7 | 3 |
| 窗前固定快照上界 `oracle(obs_any + snap)` | `any` 上界 | — | 51 | 265 | **230**（至少漏 4） | 7 | 3 |

- **配对父会话自举 95% 区间（相对 `2pf` 基线，2,000 次重采样，`seed=931`）：** 主方案 `B2` 在主对照为 **+19.60 至 +32.37 个百分点**（归档 **+28.42 至 +43.96 pp**；`B2 top_code` 主对照 **+17.57 至 +30.58 pp**；`A0_single_obs` 主对照 **+9.83 至 +17.28 pp**；`C0_ov` 主对照 **+21.63 至 +33.69 pp**；`C1_any` 主对照 **+22.17 至 +36.08 pp**）。
- **`first_nonempty` vs `top_code`：** 在主对照上 `179 → 175`（-4 页）与 `line_ceiling`（`211 → 207`，-4 页）完全一一对应，归档仅差 1 页（`194 → 193`），`dev`（`38`）、`fresh`（`5`）、`later`（`2`）完全持平。
- **`T+A` 与晚窗表现：** 仅用 `train`（484 页）训练的主方案 `B2` 在未触碰 `fresh` 命中 `5/7`（`F=6/7`，`+3/-0`），`T+A` 升至 `6/7`（`+4/-0`），但在主对照略降（`179 → 174`）；`later` 全部命中其候选上限 `2/2`（`2/3`）。`C1_any` 在 `fresh` 仅用 `train` 时跌至 `2/7`（`T+A` 回升至 `5/7`），说明跨无关同级任务放宽边界在小样本分布下会引入干扰。`16:13 UTC` 之后的 `post` 窗口仅含 1 页（1 个父会话）且无预设提交，未纳入评估。
- **未达 100×（233/234）与互斥残差分解：** 主对照 `B2` 距 233 仍差 **54 页**；且即使全知神谕在固定快照 `3fb5456d` + `obs_sub` 任意选行，上限也仅 **227/234**（`obs_any + snap` 为 `230/234`；上节来源审计的 `224/234` 仅含同轮不含先前步 `obs_sub`）。`B2` 剩余 **55 页**漏检互斥分解如下：
  - 正确文件已进前 5，但文件内行排序选错：**8 页**（`dev` 2，`archive` 8）
  - 正确文件已进前 5，但无匹配候选行或快照行漂移：**4 页**（`dev` 0，`archive` 7）
  - 正确文件在候选池且有锚点，但排在第 5 之后：**23 页**（第 6–7 位 8 页、第 8–10 位 9 页、第 11–20 位 4 页、第 21+ 位 2 页；`dev` 8，`archive` 28）
  - 正确文件在候选池，但因不在窗前固定快照中无锚点：**5 页**（`dev` 3，`archive` 13）
  - 正确文件不在严格 `sub+bare+symdef` 候选池：**15 页**（其中 10 页在 `owners & ids` 重叠同级调用中、4 页在同子会话其他无关任务 `step <= s` 调用中、1 页仅存在于窗前快照；`dev` 2，`archive` 27）。

### 补充消融与证伪结论（离线探索脚本，未触碰 `fresh`/`later`）

- **条件二次正则检索与一跳 import 扩展（`exp_v8_b3.py`，同配置 `clean_nf + sym_hint_lex`）：** 相对 `B2 bare+symdef`（`CV5 335 / dev 36 / arch 195 / hold 180`），在截断或稀疏 grep 时重搜快照正则（`B3 +pat_snap_trunc`）得 `336 / 37 / 188 / 180`，全量重搜（`B4 +pat_snap`）得 `337 / 37 / 187 / 176`，叠加已读 import 与一跳 import 图（`B5 +read_imp+imp1`）得 `332 / 38 / 198 / 175`。三者仅将主对照行上限从 `211` 增至 `211–212`，却因引入低精度候选压低 `archive` 或 `holdout`，均未取代 `B2`。
- **周级因果快照消融（`exp_v7_select.py`）：** 将 `train` 的单快照（`aug13`）替换为按日期对齐的三份周级因果快照（`aug13` / `aug20` `2732090c2d3d` / `aug27` `5bc266554063`）后，`clean_nf + sym_hint_lex` 的 `CV5` 从 `335/484` 升至 **`365/484`**（`+30` 页），说明单快照陈旧造成了显著的离线评估折损；而跨窗到单快照 `dev`/`archive`/`holdout` 分别为 `36 / 200 / 174`（`+dir_pen=0.25` 时 `archive` 达 `201/277`），说明单快照训练配合 `absent_from_snap` 去混杂已基本消除训练期偏差。
- **残差 MLP 对比（`exp_v7_select.py`）：** 在 `clean_nf + sym_hint_lex` 上拟合带 L2 正则的残差 tanh MLP（3 种子均值）后，同分布 `CV5`（`334`）、`archive`（`198`）与线性模型接近，但分布偏移到 ranked grep `holdout` 时跌至 **`171/234`**（`ULTRA_PLUS_NF` 版 `170/234`），低于凸线性 ListNet 9–10 页，因此保留凸线性模型。
- **其余证伪项：** 对 `symdef_only` 文件改用精确符号定义行锚点在 `train` 上明显不如 `first_nonempty`（`4/29` vs `16/29`，`CV5 334 → 323`）；将宽泛的 `dir_hints` 直接并入显式目录在 `dev` 上目录内命中率反而低于目录外（`2.9%` vs `6.4%`）；将 grep 片段词项按组均值中心化（`CV5 334 → 331`，`archive 195 → 192`）、同文件分配第二槽位、非凸边际 softmax 以及按调用次数强惩罚均未稳定改善跨窗表现。

### 运行时回退发现与修复

离线镜像核查发现，上一轮 `kun/src/adapters/tool/fast-context-shortlist.ts` 对最多 12 个已匹配文件读取前 4,000 行（每文件最高 128 KiB），且给真实 `grep` 匹配仅加 `+1.0` 权重，导致非匹配正文行（`related_line`）频繁覆盖真实 grep 命中：主对照从仅 grep 的 `132/234` 跌至 **`120/234`**（低于 `1pf` 的 `123`；即便忽略快照文本漂移、按仅坐标上界计分仍从 `132` 跌至 `124`），归档从 `132` 跌至 `118`（坐标上界 `127`），开发从 `26` 跌至 `24`。

本次已将经验证的零 ML 策略更新至 `kun/src/adapters/tool/fast-context-shortlist.ts`、`kun/src/delegation/fast-context-tool-host.ts`、`kun/src/adapters/tool/builtin-search-tools.ts` 与 `kun/src/ports/tool-host.ts`：
- **不再用正文扫描覆盖 grep 命中：** 已匹配的 `grep` 行全部在内存中按句法声明角色、多分支正则 IFF、查询/正则并集词项重合及 `±80` 行加权聚类密度排序；前五条已满时对磁盘 **0 次读取**。仅在需要补足路径类候选时读取文件头（最多 `16 KiB` / 64 行，取前 40 行首个声明，回退首个非空行），并保留原有路径边界、`glob`、`realpath`、禁止符号链接、`O_NOFOLLOW` 与字节预算约束。正则解析增加长度、分支数与嵌套量词保护。
- **严格跨调用复用与去重：** `createFastContextToolHost` 在同一次检索子运行内缓存已完成且非错误的 `grep`/`glob` 紧凑摘要（上限 16 条）及已读相对路径，仅向满足 `owners <= entry.owners` 且 `allowedReadPaths` 一致的后续 `grep` 传入只读快照；先前 `grep` 行标注为 `related_line`（不冒充当前 grep 匹配），排除自引用与已读文件，并将摘要 ID 列表与已读计数纳入 memo 键。
- 上述在线改动不加载离线训练权重；上表 `rt_v2_prior_sub`（`decl40`：`31 / 156 / 150 / 3 / 2`）仍是历史日志与固定快照上的离线镜像成绩，线上真实效果仍需在后续独立会话上验证。

### P1–P3 运行时对齐权重与在线接入

为消除全仓 FTS5 `term_idf` 与在线候选池 IDF 的尺度漂移，`kun/scripts/fast-context-two-stage-replay.py --runtime-aligned --locked-late` 仅在父会话隔离的 `train` 队列（484 页、158 个父会话、窗前提交 `1a6c8f679baf`，`l2=25.0`，`line_l2=18.0`，`sd_floor=0.25`，`sym_hint_lex=true`）上重拟合同架构凸线性 ListNet：64 维零磁盘 I/O 观测特征 `obsModel` 预排候选；对前 24 个候选文件各读取不超过 `24 KiB` 前缀（拒绝超过 `128 KiB`、二进制与符号链接，单文件上限 `2,500` tokens），用候选池平滑 `body_idf` 计算 12 维正文特征（未读候选按同页已读均值填补，`absent_from_body` 噪声列仅在拟合期吸收并在导出前剔除），拼接为 76 维 `fileModel`；grep 匹配文件再用 23 维 `lineModel` 选行，路径类候选复用已缓存前缀的首个非空行（`top1`）。导出至 `kun/src/adapters/tool/fast-context-shortlist-weights.ts`（仅含纯数值 `w`/`mu`/`sd` 与 `parityCheck`，不含路径、ID 或日志文本）。

`train` 5 折父会话交叉验证命中 **337/484**（文件命中 `369/484`）。使用导出后的 6 位舍入参数在各评估窗上的离线回放结果如下（均为历史日志与固定窗前快照成绩，不代表已测得的线上真实收益；主对照仍未达到 100× 对应的 `233/234`）：

| 配置 | `dev`（53） | `archive`（277） | `holdout`（234） | `holdout` 相对 `2pf` 95% CI（pp） | `fresh`（7，1 父会话） | `later`（3，1 父会话） |
|---|---:|---:|---:|---|---:|---:|
| `rt_p3_single_decl40` | 33 | 161 | 151（`+36/-3`） | `[9.32, 17.97]` | 4 | 2 |
| `rt_p3_prior_sub_decl40` | 33 | 170 | 154（`+40/-4`） | `[10.09, 19.57]` | 4 | 2 |
| `rt_p3_obs_only_step_sub_top1` | 37 | 186 | 169（`+57/-6`） | `[15.11, 28.21]` | 4 | 2 |
| `rt_p3_step_sub_decl40` | 37 | 193 | 168（`+57/-7`） | `[14.71, 27.27]` | 5 | 2 |
| **`rt_p3_step_sub_top1`（已接入）** | **37**（`+18/-0`） | **194**（`+106/-6`） | **172**（漏检 62，`+61/-7`） | **`[16.54, 29.24]`** | **5** | **2** |

相对 `2pf` 基线（主对照漏检 116 页），`rt_p3_step_sub_top1` 将主对照漏检降至 62 页（下降 **46.6%**），归档 95% CI 为 `[28.96, 43.49]` pp；相对零 ML 镜像 `rt_v2_prior_sub_decl40`（`31 / 156 / 150 / 3 / 2`）分别提升 `+6 / +38 / +22 / +2 / +0` 页。

在线实现要点：
- **P1（同轮并行批处理收尾）：** 在 `kun/src/ports/tool-host.ts` 新增可选 `ToolHost.finalizeToolBatch` 与 `onFastContextShortlistCapture`，由 `kun/src/loop/tool-execution-service.ts` 透传，在 `kun/src/loop/tool-call-dispatcher.ts` 中 `Promise.allSettled` 之后、`persistResult` 之前仅对未中止且长度 `>= 2` 的 `fastContext` 批处理触发。`kun/src/delegation/fast-context-tool-host.ts` 为已完成调用记录 `pathArg`、同批 `currentDiscoveryIds`，以及从 `read` 前 200 行提取的紧凑相对导入/裸文件名线索（各上限 24 条，不保留正文），严格按 `owners <= entry.owners` 与 `allowedReadPaths` 过滤并在批尾重算 `evidence_shortlist`，返回浅拷贝结果而不原地修改 memo 缓存，也不重跑磁盘 `grep`。
- **P2（符号索引低扇出扩展）：** `kun/src/adapters/tool/fast-context-shortlist.ts` 读取已预热的内存符号索引 `peekFastContextSymbolIndex(root)`，对任务文本与 `grep` 模式提取的强标识符查找定义；仅在去重文件数为 `1..4` 时按 `1 / len` 权重纳入未读候选，后续读取继续经过路径边界、`realpath`、符号链接拒绝、`O_NOFOLLOW`、排除目录和二进制检查。
- **P3（对齐权重两阶段排序）：** `kun/src/adapters/tool/fast-context-shortlist.ts` 加载 `FAST_CONTEXT_SHORTLIST_WEIGHTS` 执行 `64 → 76 → 23` 维打分；文件索引词干 DF 通过 `WeakMap` 复用，`<= 24 KiB` 前缀摘要按 `(readScopeKey, path)` 并发上限 6 共享缓存于单次子运行内（上限 256 项），路径类锚点直接复用 `firstNonEmpty`。

### 复现与校验补充

```sh
python3 -B kun/scripts/fast-context-two-stage-replay.py --train-plus-archive --locked-late
python3 -B kun/scripts/fast-context-two-stage-replay.py --runtime-aligned --locked-late --export-ts kun/src/adapters/tool/fast-context-shortlist-weights.ts
python3 -B -m unittest discover -s kun/scripts -p 'test_fast_context*.py'
node kun/node_modules/vitest/vitest.mjs run --root kun src/adapters/tool/fast-context-grep.test.ts src/delegation/fast-context-tool-host.test.ts src/delegation/fast-context-evidence.test.ts src/adapters/tool/fast-context-ranking.test.ts src/loop/tool-call-dispatcher.test.ts src/loop/tool-execution-service.test.ts
```

