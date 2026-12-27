# Release notes · 更新公告

Each stable release has one `release/release-v<version>.md`. CI publishes it as
the GitHub release body (`scripts/prepare-ci-release-notes.cjs`), and the desktop
app bundles it for offline use (`src/shared/release-notes-summary.ts`).

## 发版时怎么写

从 0.4.11 之后的版本起，默认使用叠卡公告。复制下面的示例到对应版本的文件，
替换版本号和内容即可。**不需要为新版注册组件、改路由或复制旧版的功能入口。**
下面仅为格式示例，不是实际发版内容。

```md
# Kun 0.4.12

这次更新让你更容易整理和查找对话。

## ✨ 新功能

- **对话分组**：把同一个项目的对话放在一起。
  1. **新建分组**：在侧栏选择「新建分组」，输入项目名称。
  2. **放入对话**：将要整理的对话拖入分组。
- **标签筛选**：点击标签，只看相关对话。
- **快速查找**：输入标题中的几个字就能找到对话。
- **其他**：优化了空列表的提示。

## 🐛 修复与改进

- **滚动位置**：返回长对话时恢复上次阅读的位置。

---

## English

This release makes it easier to organize and find chats.

### Features

- **Chat groups**: Keep chats for the same project together.
  1. **Create a group**: Choose New group in the sidebar and enter a project name.
  2. **Add chats**: Drag chats into the group.
- **Filter by label**: Select a label to see related chats.
- **Quick search**: Find a chat by typing part of its title.
- **Other**: Improved the message shown when the list is empty.

### Fixes and improvements

- **Scroll position**: Return to the last reading position in a long chat.
```

- 每项用 `- **短标题**：一句话说明`。将最希望用户看到的 1–3 项新功能放在最前面；
  “其他”不占亮点位。其余内容和完整说明可在「全部更新」查看。只有修复时直接写修复段落。
- 需要「操作预览」时，紧跟条目缩进两个空格写编号步骤，中间不要空行。步骤是只读演示，
  不会执行操作。没有步骤的卡片点开后直接定位到对应详情。
- 中文界面读取中文段，其他界面读取 `## English` 下的英文段。两种语言的卡片与步骤顺序应一致。
  安装说明放在 `## 更新方式` 或 `### How to update` 下，不作为更新项。
- **可选配图**：在 `release/previews/v<version>/` 放 16:9 PNG 或 WebP。
  `1.webp` 是第 1 张卡的封面，`1-2.png` 是第 1 张卡的第 2 步。使用 `1.zh.webp`、
  `1.en.webp` 或 `1-2.en.png` 可覆盖对应语言的通用图片。按实际卡片编号，不按原文行号。
  无图时自动使用吉祥物和当前亮点或步骤。不要在 Markdown 里嵌入远程预览地址。
- 需要真实功能入口或可操作的专属场景时，在渲染端为该版本显式实现，复用 `WhatsNewDeck`
  （参见 `WhatsNewDriveHighlights.tsx`），不要从 Markdown 生成命令或跳转。

## 发版前检查

运行 `npx vitest run src/shared/release-notes-summary.test.ts src/renderer/src/components/whats-new`。
用对应版本的构建在「设置 → 版本与更新 → 本版更新说明 → 查看」复查中英文卡片、
步骤图和「全部更新」；发版前确认文件名、标题和应用版本一致。
