---
# DESIGN.md frontmatter — machine-readable design tokens for design agents
# (e.g. Stitch, Figma plugins). Values are extracted from the live
# codebase (src/renderer/src/styles/*.css + src/renderer/src/index.css), not
# invented. Anything not in this block is editorial, not authoritative.

schema_version: 1
project: Kun
single_runtime: kun
themes: [light, dark, system]

# ---------- 1. Palette (raw hex from --ds-* tokens) ----------
palette:
  light:
    bg_app: "#f5f7fa"            # --bg-app / --ds-bg-main
    bg_sidebar: "#f4f7fb"         # --bg-sidebar / --ds-bg-sidebar
    bg_canvas: "#fbfcfe"          # --ds-bg-canvas
    surface_card: "rgba(255,255,255,0.90)"   # --ds-surface-card
    surface_elevated: "rgba(255,255,255,0.98)"
    surface_subtle: "#eef2f7"     # --ds-surface-subtle
    surface_hover: "rgba(15,23,42,0.055)"
    border: "rgba(15,23,42,0.12)" # --ds-border
    border_muted: "rgba(15,23,42,0.08)"
    border_strong: "rgba(15,23,42,0.18)"
    text: "#222222"               # --ds-text
    text_muted: "#5f6878"
    text_faint: "#8a93a4"
    text_placeholder: "#949dad"
    accent: "#0088ff"             # --ds-accent
    accent_soft: "rgba(0,136,255,0.14)"
    bubble_user: "rgba(0,0,0,0.06)"
    bubble_user_fg: "#222222"
    success: "#128a4a"
    success_soft: "rgba(17,185,129,0.14)"
    danger: "#c92a2a"
    danger_soft: "rgba(239,68,68,0.12)"
    diff_added: "#128a4a"
    diff_added_soft: "rgba(18,138,74,0.10)"
    diff_removed: "#c92a2a"
    diff_removed_soft: "rgba(201,42,42,0.10)"
    skill: "#7c3aed"
    skill_soft: "rgba(124,58,237,0.12)"
    warning_soft: "rgba(245,158,11,0.14)"
    selection: "rgba(0,136,255,0.18)"
    scrollbar_thumb: "rgba(95,104,120,0.22)"
    scrollbar_thumb_hover: "rgba(95,104,120,0.32)"
  dark:
    bg_app: "#101010"
    bg_sidebar: "#141414"
    bg_canvas: "#181818"
    surface_card: "rgba(24,24,24,0.92)"
    surface_elevated: "#202020"
    surface_subtle: "#202020"
    surface_hover: "rgba(255,255,255,0.10)"
    border: "rgba(255,255,255,0.10)"
    border_muted: "rgba(255,255,255,0.10)"
    border_strong: "rgba(255,255,255,0.16)"
    text: "#ffffff"
    text_muted: "#c7c7c7"
    text_faint: "#858585"
    text_placeholder: "#7a7a7a"
    accent: "#339cff"
    accent_soft: "rgba(51,156,255,0.18)"
    bubble_user: "rgba(255,255,255,0.08)"
    bubble_user_fg: "#ffffff"
    success: "#40c977"
    success_soft: "rgba(64,201,119,0.18)"
    danger: "#fa423e"
    danger_soft: "rgba(250,66,62,0.18)"
    diff_added: "#40c977"
    diff_added_soft: "rgba(64,201,119,0.16)"
    diff_removed: "#fa423e"
    diff_removed_soft: "rgba(250,66,62,0.16)"
    skill: "#ad7bf9"
    skill_soft: "rgba(173,123,249,0.16)"
    warning_soft: "rgba(245,158,11,0.18)"
    selection: "rgba(51,156,255,0.24)"
    scrollbar_thumb: "rgba(170,170,170,0.28)"
    scrollbar_thumb_hover: "rgba(200,200,200,0.38)"

# ---------- 2. Typography ----------
typography:
  family:
    sans: "SF Pro Text, 'PingFang SC', 'Noto Sans SC', 'Helvetica Neue', Arial, sans-serif"
    display: "SF Pro Display, 'PingFang SC', 'Noto Sans SC', sans-serif"
    mono: "SF Mono, 'JetBrains Mono', 'IBM Plex Mono', monospace"
  # Desktop conversation, composer, sidebar and settings. [CSS px at 100%, unitless line height].
  desktop_roles:
    display: [26, 1.3]
    title: [21, 1.4]
    heading: [18, 1.45]
    reading: [16, 1.7]
    body: [15, 1.55]
    ui: [14, 1.45]
    secondary: [13, 1.5]
    caption: [12, 1.4]
    micro: [11, 1.35]
  reading_measure_rem: 43
  # Legacy inventory for other surfaces. Prefer desktop_roles on migrated screens.
  size_scale_px:
    [9, 10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15, 16, 18, 21, 24, 26, 30]
  size_rhythm:
    caption: 11
    label_small: 11.5
    chip: 10
    chip_md: 12
    body_sm: 12.5
    body: 13
    body_lg: 14
    body_xl: 14.5
    title_sm: 15
    title: 16
    title_lg: 18
    display: 24
    hero: 30
  weight_scale: [400, 450, 500, 550, 600, 700]
  leading:
    tight: 5
    snug: 6
    normal: 7
  tracking:
    normal: 0
    wide: 0.04
  ui_zoom_factor:
    small: 0.82
    medium: 0.88
    large: 1.00
  # Where each scale is used:
  usage:
    hero: "Welcome card, marketing-style headings"
    title_lg: "Topbar session title, settings section H2"
    title: "Card titles, dialog title"
    title_sm: "Strong inline label"
    body_xl: "Settings subtitle, session header sub"
    body_lg: "Primary form input text, list row primary"
    body: "Default body, button text, table cell"
    body_sm: "Secondary metadata, list row secondary"
    label_small: "Tab label, table header"
    caption: "Helper text, hint line"
    chip: "Status chip, tag"

# ---------- 3. Spacing & sizing ----------
spacing:
  base_unit_px: 4
  scale: [0, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 8, 10, 12]
  # Tailwind px values: 1=4 1.5=6 2=8 2.5=10 3=12 4=16 5=20 6=24 8=32
  card_padding:
    tight: "px-3 py-2"     # 12x8
    normal: "px-4 py-3"    # 16x12
    loose: "px-5 py-4"     # 20x16
  block_gap: [1, 1.5, 2, 2.5, 3]
  # Fixed panel sizes (from Workbench.tsx defaults)
  layout:
    left_sidebar_default_px: 268
    left_sidebar_min_px: 236
    left_sidebar_max_px: 420
    right_inspector_default_px: 360
    right_inspector_min_px: 280
    right_inspector_max_px: 760
    sidebar_hard_min_px: 180

# ---------- 4. Border radius ----------
radius:
  scale_px: [4, 6, 8, 10, 12, 14, 16, 18, 22, 28, 9999]
  alias:
    sm: 6        # rounded-md
    md: 8        # rounded-lg
    lg: 12       # rounded-xl — most card surfaces
    xl: 14       # tailwind xl
    "2xl": 16    # rounded-2xl
    "2.5xl": 18  # rounded-[18px] — topbar dropdown
    "3xl": 22    # rounded-3xl
    composer: 28 # .ds-chat-composer
    pill: 9999   # rounded-full — chip / pill button / avatar
  usage:
    chip: pill
    pill_button: pill
    avatar: pill
    card_default: lg
    dialog: "3xl"
    topbar_dropdown: "2.5xl"
    composer: composer
    inline_code: sm
    icon_only_button: md

# ---------- 5. Elevation (shadows + dark-mode shadows) ----------
elevation:
  light:
    chip: "inset 0 1px 0 rgba(255,255,255,0.78)"
    card_soft: "0 10px 28px rgba(15,23,42,0.06)"
    card_strong: "0 14px 36px rgba(15,23,42,0.09)"
    panel: "0 16px 44px rgba(15,23,42,0.06)"
    shell: "0 12px 30px rgba(15,23,42,0.08)"
    composer: "0 18px 46px rgba(15,23,42,0.10), 0 5px 16px rgba(15,23,42,0.06)"
    dropdown: "0 18px 52px rgba(15,23,42,0.18)"
    topbar: "0 16px 42px rgba(15,23,42,0.05), inset 0 1px 0 rgba(255,255,255,0.64)"
  dark:
    chip: "inset 0 1px 0 rgba(255,255,255,0.045)"
    card_soft: "0 16px 42px rgba(0,0,0,0.22)"
    card_strong: "0 22px 56px rgba(0,0,0,0.30)"
    panel: "0 22px 58px rgba(0,0,0,0.35)"
    shell: "0 38px 96px rgba(0,0,0,0.55)"
    composer: "0 28px 78px rgba(0,0,0,0.45), 0 0 0 1px rgba(255,255,255,0.06)"
    dropdown: "0 22px 58px rgba(0,0,0,0.38)"
    topbar: "0 18px 44px rgba(0,0,0,0.24), inset 0 1px 0 rgba(255,255,255,0.07)"

# ---------- 6. Motion ----------
motion:
  timing_ms:
    micro: 140       # hover bg, border, color
    standard: 150     # card hover, transform
    deep: 300
  easing: ease       # mostly linear ease
  special:
    pulse: 1800      # ms, ease-in-out, infinite (logo / status dot)
    shiny_text: 2400 # ms, ease-in-out, infinite (streaming shimmer)
  transform:
    card_lift: "translateY(-1px)"
    button_press: "scale(0.985)"
  when_to_use:
    micro: "chip hover, menu item hover, focus ring swap"
    standard: "card hover, composer border on focus, topbar glass"
    deep: "modal open, route transition"

# ---------- 7. Z-index ----------
z_index:
  background: -2
  background_overlay: -1
  base: 0
  sticky: 10
  dropdown: 50
  modal: 100
  toast: 200

# ---------- 8. Window chrome & layout container ----------
window:
  app_region: drag           # html/body/-webkit-app-region
  no_drag_class: ds-no-drag  # add to anything clickable in the title bar
  macos_top_inset_px: 42     # safe area for traffic-light controls
  app_icon: src/asset/img/kun.png
  secondary_logos: [kun_mac.png, kun_tray.png, kun_tray_mac.svg]

# ---------- 9. Iconography ----------
icons:
  library: kubai-line
  variant: solid-tint
  stroke_width: 1.8
  fallback: lucide-react
  design_collections: [kubai-line, lucide, heroicons, radix-icons, tabler, ph, bi]
  default_size_px: 16
  common_sizes_px: [14, 16, 18, 20, 24]
  color: currentColor

# ---------- 10. Component patterns (the recurring building blocks) ----------
components:
  card:
    base: "border border-ds-border bg-ds-card rounded-xl shadow-sm"
    strong: "border-ds-border-strong bg-ds-elevated shadow-[ds-shadow-card-strong] backdrop-blur-xl"
  button_primary:
    base: "inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-[13px] font-semibold text-white transition hover:brightness-110"
    shadow: "0 10px 24px rgba(0,136,255,0.22)"
  button_secondary:
    base: "inline-flex items-center gap-1.5 rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover disabled:opacity-50"
  button_pill:
    base: "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] transition"
  input:
    base: "w-full rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[14px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
  chip:
    base: "inline-flex items-center gap-1 rounded-full bg-accent/10 px-1.5 py-0.5 text-[10px] font-semibold text-accent"
    muted: "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[12.5px] font-medium text-ds-muted bg-ds-subtle shadow-sm"
  user_bubble:
    base: "rounded-xl bg-ds-userbubble px-3 py-2 text-[13px] font-medium text-ds-userbubbleFg shadow-sm"
  code_inline:
    base: "rounded-md bg-ds-inline-code-bg px-1.5 py-0.5 font-mono text-[12px] text-ds-ink"
  code_block:
    base: "rounded-xl border border-ds-border-muted bg-ds-pre-bg p-3 font-mono text-[12px] leading-5 text-ds-ink"
  status_dot:
    base: "h-2 w-2 rounded-full bg-accent animate-pulse"
  kbd:
    base: "rounded bg-ds-kbd-bg px-1.5 py-0.5 font-mono text-[11px] text-ds-muted shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]"
  modal:
    container: "fixed inset-0 z-100 flex items-center justify-center bg-black/40 backdrop-blur-sm"
    panel: "w-full max-w-md rounded-3xl border border-ds-border bg-ds-elevated p-6 shadow-[ds-shadow-panel]"

# ---------- 11. Topography & gradient backgrounds ----------
backgrounds:
  app_gradient_light: "linear-gradient(180deg, #fbfcfe 0%, #ffffff 100%)"
  app_gradient_dark: "linear-gradient(180deg, #101010 0%, #181818 100%)"
  sidebar_gradient_light: "linear-gradient(180deg, rgba(248,251,254,0.98) 0%, rgba(242,247,252,0.98) 100%)"
  sidebar_gradient_dark: "linear-gradient(180deg, #181818 0%, #141414 45%, #101010 100%)"
  topbar_gradient_light: "linear-gradient(180deg, rgba(255,255,255,0.82) 0%, rgba(255,255,255,0.58) 58%, rgba(255,255,255,0.30) 100%)"
  topbar_gradient_dark: "linear-gradient(180deg, rgba(32,32,32,0.86) 0%, rgba(24,24,24,0.70) 58%, rgba(18,18,18,0.42) 100%)"
  body_glaze_light: "linear-gradient(180deg, rgba(255,255,255,0.50), transparent 22%), linear-gradient(120deg, rgba(255,255,255,0.22), transparent 34%, rgba(255,255,255,0.12) 74%, transparent)"
  body_glaze_dark: "linear-gradient(180deg, rgba(255,255,255,0.04), transparent 24%), linear-gradient(120deg, rgba(255,255,255,0.03), transparent 35%, rgba(255,255,255,0.02) 72%, transparent)"
  composer_glow: "radial-gradient(circle at top left, rgba(0,136,255,0.07), transparent 28%), radial-gradient(circle at right 14% bottom 18%, rgba(0,136,255,0.04), transparent 24%), linear-gradient(180deg, rgba(255,255,255,0.08), transparent 28%)"

# ---------- 12. i18n & copy tone ----------
i18n:
  locales: [zh, en]
  default: zh
  tone: "helpful, direct, never robotic; first-person plural when describing product ('we ship'), second-person for the user. No emoji in production copy."
  error_format: "human sentence ending in punctuation; never raw stack traces"

# ---------- 13. Brand & voice ----------
brand:
  product_name: "Kun"
  tagline: "把 Kun 的本地智能体能力带进桌面窗口"
  hero_kw: [Code, Design, Write, Connect phone]
  pillars:
    - "本地优先 (Local-first): settings, sessions, logs all on disk; model calls use your own DeepSeek API key."
    - "可观察 (Observable): every tool call, file change, reasoning step surfaces in the UI."
    - "可控制 (Controllable): approval policy + sandbox mode + interrupt + revert."
  voice: "Direct, no marketing fluff. Show what the agent did, not how great it is."

# ---------- 14. Accessibility ----------
a11y:
  focus_ring: "1px ring-1 ring-accent/30 with 40% accent border"
  focus_visible_only: true
  hit_target_min_px: 32
  contrast_target: WCAG_AA
  selection_color: var(--ds-selection)
  respects_prefers_reduced_motion: false  # TODO: pending
  keyboard_shortcuts:
    Enter: "send message"
    Shift_Enter: "newline in composer"
    Ctrl_Enter: "send message"
    Esc: "close panel / dismiss popover"

# ---------- 15. Don't (anti-patterns enforced by the codebase) ----------
dont:
  - "Use a second live agent runtime — Kun is the only one."
  - "Add AgentSwitcher / ConnectionStatusBar / RuntimeDiagnosticsDialog."
  - "Add CodeWhale/Reasonix adapters, process managers, RPC bridges, updaters, importers."
  - "Add a design/drawing starter card in the core workbench."
  - "Add /usage or /runtime slash command that opens a runtime control panel."
  - "Save settings under agents.codewhale or agents.reasonix; only agents.kun."
  - "Use emoji in production copy or as functional UI affordance."
  - "Apply a tint or hue that isn't in the palette above."
  - "Use a font outside the three declared families."
  - "Use a border radius smaller than 4px on a clickable surface."
---


# Kun — DESIGN.md

The machine-readable design-token frontmatter remains in this stable entry file. The editorial guide is split into focused chapters; the original section anchors below remain as navigation stubs.

## Focused chapters

- [桌面排版与状态层级：决策信息、阅读节奏、复测方法](docs/design/typography.md)
- [Kun 设计工程指南：异步操作与工作连续性](docs/design/interaction-guidelines.md)
- [Foundations, visual language, architecture, and Kun runtime](docs/design/foundations-and-runtime.md)
- [Desktop shell, renderer, persistence, operations, and references](docs/design/desktop-renderer-and-operations.md)

## Stable section navigation

## 0. How to read this file
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

## 1. Project at a glance
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

## 2. Design principles

**Kun 是本地优先的 AI 工作台。用户可以把执行交给 Agent，同时看得清发生了什么，决定哪些结果进入自己的工作。**

### 现有理念与取舍

| 原则 | 在 Kun 里的体现 | 设计时如何取舍 |
| --- | --- | --- |
| 本地优先 | 会话、设置和日志由本地运行时管理；模型和算力可以来自远端。 | 说清数据在哪里、何时会发往外部。不要把「本地优先」写成「完全离线」。 |
| 可观察 | Code 有变更对比，论文引用能跳回原文，Notebook 能检查变量和运行结果。 | 先展示结果和影响，再提供可核对的证据。用户不必从日志里猜结论。 |
| 可控制 | 审批、沙箱、中断和隔离工作区让执行与采纳分开。 | 区分「Agent 已完成」「检查已通过」「已合入」。不可逆的操作应在执行前说明范围。 |
| 围绕工作对象组织界面 | Design 看画布，Code 看差异，Work 看文档，Notebook 看单元格；共用会话、审批和模型配置。 | 让用户在对象旁边提问、修改、核对。统一操作含义，不强求每种工作都长成聊天框。 |
| [布局随空间变化，工作不中断](#布局随空间变化工作不中断) | 窗口收窄时，导航和工具给当前任务让出空间；拉宽后恢复原布局。 | 先保住正在读、写或核对的内容和下一步操作。自动收起不改写用户偏好。 |
| 让内容占据视觉中心 | 浅深主题使用分层表面、语义色和统一的排版层级；文案直接描述动作。 | 用间距和字重表达结构，把强调色留给重点。错误说清什么没完成、用户可以怎么做。 |

产品依据见 [README · Core workspaces](README.md#core-workspaces)；视觉与文案依据见本文件的 Typography、Elevation、i18n、Brand 和 Accessibility。

### 状态决定视觉重点

**平时足够安静，工作过程足够透明，需要用户作决定时足够清晰。** 先问「如果用户只看一眼，现在最不能漏掉什么？」同一个会话在不同阶段有不同答案。

| 当前状态 | 第一眼要看清 | 随后能核对 |
| --- | --- | --- |
| 正在执行 | 当前动作、停止入口 | 已完成的步骤与耗时 |
| 等待授权 | 做什么、对谁做、范围和期限，如何拒绝 | 理由、原始参数与差异 |
| 出现异常 | 影响了什么，能否重试、修复或继续 | 出错步骤、日志、是否已有恢复证据 |
| 执行完成 | 成果、限制与尚未验证的部分 | 折叠的工作记录、引用和检查结果 |
| 等待采纳 | 对象和实际变更，采纳或放弃的后果 | 生成过程、验证证据与回退方式 |

- **内容优先，渐进展示。** 可以省去重复信息，不能省去影响决定的信息。两条授权路径若只在末尾不同，区别必须在选择前可见；折叠日志时，失败比耗时重要。对分支、工作区和同名文件也做同样检查。
- **关系先于装饰，密度随场景变化。** 先用间距、缩进和字重表示归属。正文留出阅读空间，工具行紧凑，决策行允许换行。减轻一组文字的视觉重量，先去掉重复标签，不靠整体降透明度。
- **看实际字形，保持工作连续。** 用真实的中英混排、数字和路径检查换行、可读性和复制结果。流式追加、翻译、字体切换或状态更新时，保护用户正在看的段落、焦点和下一次点击的目标。

评审时做三件事：**缩小**看主次，**收窄**看哪些内容先消失，**让状态动起来**看阅读位置和操作目标。见[排版验收方法](docs/design/typography.md#验收方法)。

### 布局随空间变化，工作不中断

**空间不够时，先收起次要界面，不把整页等比缩小。** 优先保留什么，取决于用户正在做什么：在会话里追踪执行，先保对话；在 Work 里改稿，先保正文和光标所在的段落。

根据当前区域的可用空间决定何时重排。放大字号、打开并排面板和拖窄窗口都可能触发重排。用真实标题、路径和操作文案检查，在它们互相遮挡之前切换布局。设计每个工作区时，先回答五个问题：

| 取舍 | 设计规则 | 以 Agent 会话为例 |
| --- | --- | --- |
| 保留什么？ | 给当前工作对象留出可读、可编辑的空间。 | 并排放不下时，让对话独占一列。 |
| 收起什么？ | 次要导航逐级收起，始终留有重新打开的入口。 | 会话列表 → 图标栏 → 侧边抽屉。 |
| 什么可以移位？ | 工具换位置，保留正在看的内容和选中项。 | 代码变更从右侧并排改为标签切换，再窄时从底部打开。 |
| 什么可以精简？ | 先省重复文字，再收纳低频操作；图标要有可访问名称。 | 顶栏从图文变为图标，低频操作移入「更多」。 |
| 什么必须固定？ | 下一步关键操作始终可达，不被浮层遮住。 | 输入区留在底部，停止和审批就地处理，拒绝与确认都能看清。 |

**自动收起是临时的，手动选择才是偏好。** 空间充足后，恢复自动收起的面板和用户设定的宽度。用户主动关闭的面板仍保持关闭。切换布局不丢草稿、不重置阅读位置，也不抢走输入焦点。

### 交互建议：动作留在原位，状态单独说明

[Loki 的按钮案例](https://x.com/lokidotdev/status/2136076927094149587)提醒我们：用加载图标替换文字，会让按内容定宽的按钮收缩。在 Kun 里还要考虑相反的情况：长进度文案、计数和新出现的操作也会把相邻按钮推走。

- **不会改变动作**：保留标签，只替换等尺寸图标。纯文字按钮可保留原标签占位，叠放加载指示，保留可访问名称。参考 [AgentUpdateHelpButton](src/renderer/src/components/ade/AgentUpdateHelpButton.tsx)。
- **会改变动作**：例如「朗读 → 停止」，用当前语言的两个短标签共同决定宽度。阶段和进度放到已有状态区，停止始终可达。
- **工作现场**：后台更新不抢焦点、不抢滚动、不丢草稿。允许用户展开内容、改变容器宽度或字号时重排，不用固定宽度牺牲可读性。

首个试点是已完成回答的操作栏。见 [Electron 同宽对照图](docs/design/figures/assistant-actions-electron.png)和[设计工程指南](docs/design/interaction-guidelines.md)：操作状态、录音入口取舍、多语言与键盘复测方法，以及后续设置弹窗建议。

## 3. How the project should look and feel
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 3.1 The "feel" in one paragraph
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 3.2 Canvas, surface, elevation
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 3.3 Color, when to use it
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 3.4 Typography
桌面会话、执行过程、输入框、侧栏与设置复用 `typography.desktop_roles` 的九个[语义角色](src/renderer/src/styles/base-shell/typography.css)。默认正文 16px / 1.7，最大 43rem（688px）；代码块、表格和媒体可用到 49.5rem。保持标题与首段比普通段落更近，按实际渲染的间隔验收。参见[排版规则与离线对照实验](docs/design/typography.md)。

### 3.5 Spacing & rhythm
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 3.6 Radius, shape, and "softness"
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 3.7 Elevation & shadow
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 3.8 Motion
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 3.9 Layout grammar
按[响应式布局原则](#布局随空间变化工作不中断)分配空间。各工作区共用取舍方法，不照搬同一组断点。会话工作区的具体阈值见[布局计算](src/renderer/src/components/workbench/responsive-layout.ts)和[容器样式](src/renderer/src/components/workbench/responsive-layout.css)。

**验收要走一个来回。** 打开工具、写一段未发送的草稿，逐步收窄再拉宽；再手动关闭工具，放大字号后重复。检查临界宽度附近是否反复跳动、键盘能否找回收起的操作、草稿和选中项是否保留，以及两次拉宽后面板是否分别恢复和保持关闭。

### 3.10 Voice and copy
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 3.11 Theme switching
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 3.12 What "on-brand" looks like — quick test
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

## 4. Top-level architecture
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

## 5. Core runtime: Kun
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 5.1 Module layout
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 5.2 Hexagonal shape
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 5.3 Cache-first agent loop
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 5.4 HTTP/SSE surface
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 5.5 Thread record & relation
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 5.6 Approval & sandbox
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

### 5.7 Persistence
Full content: [docs/design/foundations-and-runtime.md](docs/design/foundations-and-runtime.md)

## 6. Desktop shell (Electron)
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 6.1 Process roles
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 6.2 Module layout
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 6.3 The kunGui API surface
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 6.4 The runtime adapter
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

## 7. Renderer (React 19 + Zustand 5)
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 7.1 Top-level shape
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 7.2 State
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 7.3 The AgentProvider interface
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 7.4 Workbench internals
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 7.5 Workbench routes, one store
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

## 8. Data persistence (renderer + main)
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

## 9. Key subsystems
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 9.1 Tool execution & approval
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 9.2 Plan mode
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 9.3 Context compaction
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 9.4 Write-mode completion & RAG
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 9.5 Connect phone automation
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 9.6 Updater
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

### 9.7 Logging
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

## 10. Security model
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

## 11. Constraints (do not violate)
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

## 12. Extension guide
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

## 13. Verification
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

## 14. Key files index
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)

## 15. References
Full content: [docs/design/desktop-renderer-and-operations.md](docs/design/desktop-renderer-and-operations.md)
