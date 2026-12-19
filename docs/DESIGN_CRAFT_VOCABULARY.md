# Kun 设计工艺词汇与症状诊断规范

> 本文提炼自 [Topinspo Design Vocabulary](https://www.topinspo.design/vocabulary)（105 项 UI/UX 与 AI 原生交互词汇），结合 Kun Design 的既有质量门禁、静态审计与多代理协作链路，沉淀为可贯穿「规划 → 生成 → 审查 → 修复 → 交付实施」全流程的统一设计语言。

---

## 1. 优先级与适用边界

在 Kun 的所有设计任务（HTML 页面、Screen 画板、组件原型、Design→Code 实施与只读设计审查）中，规则优先级如下：

1. **项目主题与用户显式约束优先**：项目根 `DESIGN.md`、任务锁定的 `DesignTaskProfile`、选区局部修改范围，以及已锁定的 `PatternSnapshot` 始终优先于通用工艺默认值。
2. **仅作工艺与交互约束**：本规范统一术语、视觉几何、控件语义与诊断处方，不强制特定品牌色、不引入外部 UI 运行时，也不复制外站源码。
3. **与 Kun 静态/运行时审计严格对齐**（见第 6 节冲突防线）：任何工艺细则均以通过 Kun 现有质量检查为前提。

---

## 2. 在 Kun 设计流程中的落点

| 流程阶段 | 核心目标 | 对应 Kun 规范与实现位置 | 本规范承担的作用 |
|---|---|---|---|
| **1. 规划（Plan）** | 明确页面/屏幕目标、主次行动、核心状态与控件选型 | `src/renderer/src/design/design-foundation.ts`、`design-pages.ts`、`design-mode/design-mode-workflow.ts` | 提供统一控件选型边界与状态覆盖基线 |
| **2. 生成（Author）** | 输出高工艺、响应式、有完整状态的 HTML / 组件稿 | `kun/src/prompt/design-authoring-rules.ts`（`DESIGN_CRAFT_LINES`）、`kun/src/loop/design-html-page-mode.ts`、`kun/src/delegation/builtin-profiles.ts`（`COMPONENT_DESIGNER_PROFILE`）、`surface-specialist-profiles.ts`（`design-screen-designer` / `design-system-architect`） | 注入精炼后的 7 大工艺域 + AI UI 编写准则 |
| **3. 技能引导（Skill）** | 在对话或独立组件任务中自动注入视觉工艺标准 | `src/main/skill-bundled.ts`（`design-system` skill）、`resources/bundled-skills/component-design/SKILL.md` | 沉淀工艺底线与四症状自检清单 |
| **4. 审查（Critique）** | 把“感觉不对劲”转成可执行的文件/元素级修改处方 | `kun/src/delegation/builtin-profiles.ts`（`DESIGN_REVIEWER_PROFILE`）、`kun/src/hooks/builtins/design-quality-hook.ts`、`src/renderer/src/design/html-quality/` | 提供症状驱动（Cramped / No focus / Muddy / Stiff / 控件错配 / AI UI）审查框架 |
| **5. 修复（Repair）** | 对静态/运行时审计暴露的问题执行定向小步修复 | `src/renderer/src/design/html-quality/layout-and-runtime-findings.ts`（`designQualityRepairDirective`）、`repair-prompt.ts` | 用具体可落地的几何/色彩/交互处方强化修复 playbook |
| **6. 实施与交付（Implement）** | 将通过审查的设计忠实还原为项目惯用生产代码 | `src/renderer/src/design/design-context.ts`（`DESIGN_SYSTEM.md`）、`design-implement-prompt.ts` | 保持画板与生产代码共享同一份 `DESIGN_CRAFT_LINES` |

---

## 3. 症状驱动诊断规范（Symptom-based Critique）

当设计稿或组件“看起来廉价/别扭”时，审查者与设计师先按 **6 类症状** 归因，再下发具体处方，禁止只说“优化排版”或“提升高级感”。

| 症状 | 典型表现 | 核心排查词汇 | 标准修复处方 |
|---|---|---|---|
| **Cramped（拥挤）** | 文本贴边、字段分组不清、卡片底部参差、标签折行撑乱列表、表单全宽拉伸 | Padding、Gap、Line Height、Proximity、Whitespace、Key-Value Alignment、Bottom-Aligned CTA、Hanging Indent、Proportional Inputs、Line Clamp、Middle Truncation、Avatar Stack、Badge Counter、Tag Overflow、Edge Fade、Floating Bar、Hover Reveal、Progressive Disclosure、Context Chips、Response Versions、Selection Toolbar | 分离容器内边距与子项间距；标签距输入框 6px、组间 ≥16–18px；正文行高 ~1.6–1.7；等高卡片用 `flex-column` + CTA `margin-top: auto` 底部对齐；短字段按内容定宽同行并排；摘要用 `line-clamp`；多标签单行截断为前几项 + `+N`；低频项收进 Progressive Disclosure；重生成回复收在同卡 `‹ n/m ›`。 |
| **No focus（无重心）** | 满屏彩色按钮、主次文本同灰同重、大数字与小单位上下漂移、危险操作混在普通菜单里 | Hierarchy、Font Weight、Baseline Alignment、Shortcut Hint、Accent、Muted Text、Semantic Color、Tint & Shade、Disabled State、Destructive Action、Status Dot、Button Hierarchy、Tabs vs. Segmented、Bento Grid、Split Button、Breadcrumb、Step Indicator、Selection Card、Diff View、Approval Gate、Structured Output | 每区只留一个强调色与一个主按钮，次要降为描边或文本；建立三阶文本灰度（主文/次级/弱化元数据）；紧凑列表靠字重（600）拉层次而不乱放大字号；大数字配小单位用 `align-items: baseline`；快捷键右对齐为独立等宽 keycap；危险项置底并用 hairline 分割线与克制深红隔离。 |
| **Muddy（发脏/发灰）** | 卡套卡、粗重黑边框、单层糊黑阴影、100% 高饱和状态块、半透明脏禁用按钮、数字列抖动 | Divider vs. Space、Tracking、Tabular Numbers、Text Balance、Digit Grouping、Contrast、Tint & Shade、Disabled State、Status Dot、Border Radius、Concentric Radius、Nested Cards、Hairline Border、Optical Alignment、Icon Container、Aspect Ratio、Layered Shadow、Scrim、Edge Fade、Sticky Header、Drag Lift、Secret Field、Split Pane、Citation Pill | 扁平化为单层卡片，先用间距分组再按需加低对比 hairline（`0.5–1px` 低透明中性线）；嵌套圆角按 `inner = outer - padding` 计算；多层极淡阴影替代单层糊黑阴影；状态改用同色 ~8% 浅底 + 淡细边 + 深字（或紧凑行 6px 状态点）；禁用态改扁平哑光浅灰面零阴影；数字列与计时器加 `tabular-nums`；异形图标做视觉居中。 |
| **Stiff（生硬）** | 线性匀速切换、硬切无方向感、下拉菜单从中心蹦出、点击无反馈、提交时按钮变窄致旁边控件跳动 | Easing、Directional Motion、Spring、Stagger、Press State、Shared Element、Origin-Aware Motion、Hover Reveal、Loading Button、Exit Motion、Scroll Snap、Number Ticker、Hold to Confirm、Streaming Text、Undo Toast、Voice Input | 入场采用 `cubic-bezier(0.32, 0.72, 0, 1)` ease-out 或轻快弹簧；导航按前进/返回方向滑动；浮层 `transform-origin` 锚定触发角；按钮按压 `scale(0.97)` 120ms；加载按钮锁定宽度并淡入居中 spinner 防兄弟控件跳动；删除项先淡出滑离再平滑补位；严格提供 `prefers-reduced-motion` 降级。 |
| **控件语义错配** | Tooltip 里塞按钮、详情页用 Modal 遮住上下文、Switch 要点保存才生效、报错堆在表单顶部 | Popover vs. Tooltip、Modal vs. Drawer、Tabs vs. Segmented、Switch vs. Checkbox、Empty State、Inline Validation、Skeleton、Combobox、Input Affix、Split Button、OTP Input、Inline Edit、Dropzone、Range Slider、Character Counter | 严格按第 4 节「控件选型铁律」替换：可点击内容迁入 Popover；详情查看改右侧 Drawer；同数据视图切换改 Segmented Control；提交生效改 Checkbox；校验错误紧贴出错字段下方并标红；加载态用同布局 Skeleton。 |
| **AI UI 缺陷** | 长串思考过程压住答案、原始工具日志刷屏、文件路径贴满输入框、AI 改写直接覆盖或靠弹窗打断可逆动作 | Prompt Composer、Streaming Text、Thinking Disclosure、Citation Pill、Slash Command、Diff View、Undo Toast、Suggested Prompts、Tool Call Steps、Context Chips、Approval Gate、Structured Output、Ghost Text、Response Versions、Voice Input、Selection Toolbar | 思考折叠为单行让答案先导；工具调用按步渲染图标与人话标签；引用文件放输入框上方可移除 Context Chips；来源用文内编号 Citation Pill；改写用行内红删绿增 Diff View；可逆动作直接执行 + Undo Toast，外部/不可逆动作前置结构化 Approval Gate。 |

---

## 4. 关键控件与交互选型铁律（Decisions, Not Guesses）

| 场景对立 | 决策准则 | 反例（禁止） |
|---|---|---|
| **Divider vs. Space** | 优先用间距与亲密关系分组；仅在空白不足以区分相邻组时使用低对比 hairline 分割线。 | 每条列表项之间都画一条高对比灰线。 |
| **Popover vs. Tooltip** | Tooltip 仅放简短只读标签；凡是包含链接、按钮、输入框或可复制内容的浮层必须用 Popover。 | 在鼠标移走即消失的 Tooltip 里放“复制链接”按钮。 |
| **Modal vs. Drawer** | Modal 仅用于必须打断全局流程的确认；查看或编辑列表项详情优先用侧边 Drawer 保留原页面上下文。 | 点任务列表一行就弹居中 Modal 遮死整个任务表。 |
| **Tabs vs. Segmented** | Tabs 用于切换不同页面或业务模块；Segmented Control 用于切换同一份数据的视图或时间范围（如 `7D / 30D / 90D`）。 | 在卡片小指标旁用页面级下划线 Tabs，或用 Segmented 做顶层页面导航。 |
| **Switch vs. Checkbox** | Switch 表示**立即生效**的状态切换；Checkbox 表示**随表单提交**才生效的选择。 | 拨动 Switch 后还要点底部“保存”，或勾协议条款用 Switch。 |
| **Tint & Shade / Status Dot vs. 实心大色块** | 状态胶囊用 ~8% 同色浅底 + 淡同色细边 + 深同色字；高密度列表/表格优先用 6px 语义圆点 + 中性文字。 | 用高饱和 100% 实心红/绿/黄块铺满状态列，压过主体内容。 |
| **Undo Toast vs. Approval Gate** | 内部、可逆操作直接执行并弹出 5s Undo Toast；外部发送、资金/权限/删除等不可逆动作必须暂停在结构化 Approval Gate（或长按确认 Hold to Confirm）。 | 归档一封邮件也弹“确定吗？”Modal，或发送外部邮件前毫无确认。 |
| **Skeleton vs. Spinner** | 区块/列表加载优先展示与最终布局一致的 Skeleton 占位；局部按钮提交用宽度锁定的居中 Spinner。 | 整页空白正中只转一个孤零零的菊花，或按钮加载时宽度塌缩导致工具栏抖动。 |

---

## 5. 七大工艺域 + AI UI 完整词汇提炼（105 项全覆盖）

### 5.1 间距与布局结构（10 项）
- **Padding / Gap / Whitespace**：区分容器内边距与元素间距；用有意图的留白突出核心，不靠加框叠盒子。
- **Line Height**：正文 `1.6–1.7` 防折行拥挤，标题收紧至 `~1.2`。
- **Proximity**：标签紧贴对应输入框（如 `6px`），不同字段组之间留出明显间距（如 `18px`）。
- **Divider vs. Space**：先间距、后细线。
- **Key-Value Alignment**：元数据拆成左定宽弱化标签 + 右对齐数值两列，去掉行内冒号粘连。
- **Bottom-Aligned CTA**：并排卡片等高（`flex-direction: column`），底部行动按钮用 `margin-top: auto` 锁在同一水平基线。
- **Hanging Indent**：列表图标/项目符号占据固定左侧槽位（如 `20px`），折行文字与首行左缘齐平。
- **Proportional Inputs**：输入框宽度匹配预期内容长度，短字段（如州/邮编、区号）同行并排，不全部 100% 拉伸。

### 5.2 排版与数据格式化（12 项）
- **Hierarchy / Font Weight**：以字号、字重与颜色建立 3 级扫描顺序；紧凑列表优先靠字重（`600`）区分，不盲目增大字号。
- **Tracking**：小号全大写标签放宽字距（`+0.08em`–`+0.12em`）；正文保持默认，标题在 Kun HTML 稿中保持 `letter-spacing >= 0`（见第 6 节）。
- **Tabular Numbers**：价格列、指标数、进度、计时器一律启用 `font-variant-numeric: tabular-nums`，小数点对齐且刷新不抖动。
- **Text Balance / Line Clamp**：短标题加 `text-wrap: balance` 防孤字；卡片摘要统一 `line-clamp` 保证行高整齐。
- **Baseline Alignment**：大数字与小单位（如 `$29 / month`、`128 ms`）用 `align-items: baseline` 共享同一阅读基线，不用 `center`。
- **Shortcut Hint**：快捷键从菜单文案中拆出，右对齐为独立浅边等宽 keycap（如 `⌘ K`）。
- **Middle Truncation**：长文件名、路径、哈希采用中间截断（如 `design-sy…light.css`），同时保留前缀与扩展名/版本后缀。
- **Inline Code**：正文中的命令、路径、token 用等宽字体 + 极浅灰底胶囊 + `0.5px` 细边区分。
- **Relative Time / Digit Grouping**：动态流显示易扫读的相对时间（悬停看精确时间戳）；长账号/卡号/ID 用等宽数字按 4 位节奏分组。

### 5.3 色彩与状态语义（8 项）
- **Accent**：全区唯一强调色只服务于最重要的单一 CTA，次要按钮降为中性色。
- **Contrast / Muted Text**：正文与背景对比度远高于 `4.5:1`，次级与时间戳分阶降明度且保证可读底线。
- **Semantic Color / Tint & Shade / Status Dot**：绿成功、琥珀预警、红错误，其余克制中性；状态胶囊用同色浅底 + 淡细边 + 深字，紧凑行用 6px 语义圆点 + 轻光晕 + 中性文字。
- **Disabled State**：禁用控件改为扁平哑光浅灰面 + 弱化字 + 零阴影，不简单对深色按钮降 `opacity`。
- **Destructive Action**：不可逆危险菜单项置于底部、上方加 hairline 分割线、用克制深红文字与图标。

### 5.4 几何形态与紧凑数据元素（12 项）
- **Border Radius / Concentric Radius**：收拢到克制统一圆角体系（如卡片 12px / 控件 8px，或产品紧凑态 6–8px）；嵌套元素严格遵守同心圆角公式 `innerRadius = outerRadius - padding`。
- **Nested Cards / Hairline Border**：禁止卡套卡；用 `0.5px–1px` 低透明中性细边替代粗重灰框。
- **Optical Alignment**：对视觉重心偏斜的图形（如圆内播放三角）做 2–3px 视觉微调，不只看数学居中。
- **Avatar Stack / Icon Container**：协作者头像重叠（如 `-8px`）+ `2px` 背景切边环 + `+N` 溢出徽章；列表异形图标装进统一尺寸圆角浅底小方格对齐左缘。
- **Badge Counter / Tag Overflow**：计数徽章 `tabular-nums`、`99+` 封顶、数量为 0 时隐藏；多标签限单行显示前几项 + `+N` 溢出胶囊（悬停预览隐藏项）。
- **Aspect Ratio**：媒体卡片锁死统一 `aspect-ratio` + `object-fit: cover`，不拉伸且相邻底边对齐。
- **Segmented Bar / Sparkline**：多分类占比合并为一条带 `2px` 间隙的分段胶囊条 + 一行图例；紧凑 KPI 卡趋势图去掉坐标轴与网格线，仅留 `1.5px` 趋势折线与末端点。

### 5.5 层级深度、滚动与视口边界（9 项）
- **Layered Shadow / Scrim**：用 3–4 层极淡阴影 + 细边环替代单层糊黑阴影；弹窗背后配 ~26% 暗幕聚焦前景。
- **Edge Fade**：横向滚动标签/导航条溢出边缘用 CSS `mask-image` 渐变淡出，避免硬切文字。
- **Sticky Header / Sticky Column**：吸顶表头与宽表固定首列（`position: sticky; left: 0`）在滚动时具备不透明背景 + hairline 接缝 + 轻微阴影，让滑过行清晰退入其下。
- **Floating Bar**：多选批量操作在底部浮起高对比操作条（如 `2 selected · Archive · Delete`），不把顶部工具栏塞满。
- **Card Stack / Drag Lift**：排队通知/卡片以逐级缩放（`0.94` / `0.88`）和偏移叠放；拖拽项抬升（`scale(1.03)` + 多层阴影）、原位留虚线槽、兄弟项微暗。
- **Viewport Flip**：下拉菜单与 Popover 检测容器/视口边缘自动向内翻转，绝不被视口裁切。

### 5.6 动效与触觉反馈（13 项）
- **Easing / Spring / Stagger**：入场采用 `cubic-bezier(0.32, 0.72, 0, 1)` ease-out（快起缓停）或轻快弹簧（用于选中胶囊切换）；列表项按 `40–50ms` 错峰入场（总时长 ≤450ms）。
- **Directional Motion / Shared Element / Origin-Aware Motion**：子页按前进/返回方向推拉滑动；缩略图到详情保持共享元素连贯；菜单/浮层 `transform-origin` 对齐触发按钮角落（`scale(0.92)` + 微移展开）。
- **Press State / Hold to Confirm**：点击瞬间 `scale(0.97)`（~120ms）给予触觉回应；高危不可逆按钮可用长按填充确认（中途松手复位）。
- **Hover Reveal / Loading Button / Exit Motion**：行操作图标静默隐藏、悬停或 `:focus-within` 时渐显；异步提交按钮锁定宽度并切为中心 spinner 防工具栏跳动；移除卡片先滑出淡化再平滑收拢剩余行。
- **Scroll Snap / Number Ticker**：横向卡片流使用 `scroll-snap-type: x mandatory` 磁吸停靠；动态数字仅纵向滚动变化的 tabular 位。

### 5.7 通用 UI 控件与表单精修（25 项）
- **核心选型与状态**：Button Hierarchy、Touch Target（视觉图标可小巧，点击热区 ≥40×40px）、Empty State（图标 + 一句说明 + 主 CTA）、Inline Validation、Skeleton、Popover vs. Tooltip、Modal vs. Drawer、Tabs vs. Segmented、Switch vs. Checkbox。
- **信息架构与导航**：Command Palette（`⌘K` 全局动作检索）、Bento Grid（按信息权重差异化尺寸，替代四宫格均分）、Progressive Disclosure（常用前置、低频折叠进“高级选项”）、Breadcrumb（可点击层级路径 + 加粗当前页）、Step Indicator（已完成勾、当前进度环、未开始虚线环三态分离）。
- **高频复合控件**：Combobox（顶部固定实时搜索框的长下拉）、Input Affix（单位/协议前缀置于输入框内部弱化槽）、Split Button（主动作 + 右侧下拉变体，避免同类按钮排满栏位）、Selection Card（富单选转为整卡点击 + 柔色底 + 激活描边）、OTP Input（`3 + 3` 单字格 + 激活焦点环）、Inline Edit（静默纯文本、点击就地现聚焦框）、Secret Field（等宽脱敏 `tk_live_••••4e9a` + 行内显隐/复制图标）、Range Slider（凹槽轨道 + 激活区间 + 双滑块 + 实时范围值）、Dropzone（居中虚线拖拽区 + 格式与大小上限说明）、Split Pane（`1px` 细线包在 `14px` 隐形抓取带内，悬停/拖拽才显手柄）、Character Counter（限长输入框内紧凑计数 + 仅高亮溢出尾部字符）。

### 5.8 AI / Agent 原生界面模式（16 项）与 Kun 模式库映射

| Topinspo AI UI 词汇 | 设计准则 | Kun 现有 Pattern Library 对应状态 |
|---|---|---|
| **Approval Gate** | 外部或不可逆动作前暂停，展示明确作用域/影响与 Reject / Approve | 已覆盖：`approval-handoff-gate`（`src/renderer/src/design/patterns/cards/approval-handoff-gate.ts`） |
| **Tool Call Steps** | 逐行展示工具调用状态图标与人话标签，替代纯菊花和原始日志 | 已覆盖：`tool-call-trace`、`agent-execution-tree` |
| **Thinking Disclosure** | 将推理过程折叠为单行摘要（如 “Thought for 4s”），让正文答案先导 | 部分覆盖：`artifact-disclosure`、`run-evidence`；可演进独立思考折叠卡 |
| **Selection Toolbar** | 在高亮文本旁浮出紧凑 AI 改写胶囊，替代顶部常驻大工具栏 | 已覆盖：`context-toolbar`、`selection-feedback` |
| **Prompt Composer** | 多行输入框内置附件、模型选择 chip 与圆形发送键 | 已写入 `DESIGN_CRAFT_LINES`；后续可纳入 Pattern Card 候选 |
| **Context Chips** | 引用文件/片段以可移除紧凑胶囊排在输入框上方，不贴裸路径进正文 | 已写入 `DESIGN_CRAFT_LINES` / `component-design` |
| **Streaming Text** | 首字即时流式输出配光标，避免长时间空白等待 | 已写入 `DESIGN_CRAFT_LINES` |
| **Citation Pill** | 文内编号引用胶囊 + 底部紧凑来源卡，不堆原始 URL | 已写入 `DESIGN_CRAFT_LINES`；可与 `run-evidence` 协同 |
| **Slash Command** | 光标处输入 `/` 就地唤起 AI 动作菜单 | 已纳入本规范与审查清单 |
| **Diff View** | 行内红删绿增展示 AI 改写，底部配 Accept / Reject | 已写入 `DESIGN_CRAFT_LINES` / `design-reviewer`；后续可演进 Pattern Card |
| **Undo Toast** | 可逆操作立即生效并给 5 秒 Undo Toast，替代“确定吗？”弹窗 | 已写入 `DESIGN_CRAFT_LINES` 与 `weak-destructive-action-safety` 修复 playbook |
| **Suggested Prompts** | 空会话问候下方提供 3 个可直接点击填充的建议词 chip | 已纳入本规范与空状态实践 |
| **Structured Output** | 抽取的日程/票据/记录用类型化卡片 + 直接操作按钮呈现，替代啰嗦对话 | 已纳入本规范与审查清单 |
| **Ghost Text** | 光标后用弱化灰字预显行内补全 + 轻 `Tab` 键提示，不弹阻塞菜单 | 已纳入本规范 |
| **Response Versions** | 重生成的回答收敛在同一消息卡内，以 `‹ 2/3 ›` 步进切换 | 已写入 `DESIGN_CRAFT_LINES` |
| **Voice Input** | 实时单色波形条 + `tabular-nums` 计时 + 明确取消/发送按钮，替代静态圆点 | 已纳入本规范 |

---

## 6. 与 Kun 既有质量门禁的对齐与冲突防线

把外部设计词汇吸收到 Kun 时，必须避免与 Kun 已上线的静态检查器产生规则打架：

1. **字距（Tracking）边界**：
   - `kun/src/quality/rules.ts` 的 `quality-display-tracking-floor` 禁止 `letter-spacing < -0.04em`；
   - `src/renderer/src/design/html-quality/patterns.ts` 的 `NEGATIVE_LETTER_SPACING_RE` 会对任意负 `letter-spacing` 触发 `weak-typography-constraints`。
   - **Kun 统一约定**：HTML 设计稿中正文与标题保持 `letter-spacing >= 0`，仅对小号全大写标签使用正向放宽（`+0.08em`–`+0.12em`），不照搬 `-0.045em` 负字距。
2. **动效（Motion）边界**：
   - `kun/src/quality/rules.ts` 的 `slop-bounce-elastic-easing` 禁止 `cubic-bezier` 控制点越界 `[0, 1]`；
   - `src/renderer/src/design/html-quality/static-audit-layout-and-interaction.ts` 禁止 `@keyframes` 动画化布局属性（`top/left/width/height/margin/padding`）并要求 `@media (prefers-reduced-motion: reduce)`。
   - **Kun 统一约定**：采用 `cubic-bezier(0.32, 0.72, 0, 1)` 或受控弹簧参数，仅动画化 GPU 合成属性（`transform`、`opacity`、`clip-path`、`stroke-dashoffset`），且所有动画均配 `prefers-reduced-motion` 兜底。
3. **悬停显隐（Hover Reveal）的无障碍补全**：
   - 行级操作隐藏可降低视觉噪音，但在 Kun 中必须同时绑定 `:focus-within`（并在触屏断点保持可见），防止键盘与移动用户无法操作。
4. **Prompt 切片与字符预算兼容**：
   - `DESIGN_CRAFT_LINES` 前 5 行顺序（Header / Anti-AI-slop / Icons / Color / Typography）被 `design-foundation.ts`、`design-pages.ts`（`slice(0, 4)`）和 `design-canvas-mode.ts`、`svg.ts`（`slice(0, 5)`）依赖，后续维护须保持前 5 项索引稳定，不把整份 105 条清单原样塞入单次 prompt。
