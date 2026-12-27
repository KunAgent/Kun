# 在 Kun 桌面版使用 Orca 插件

Orca 兼容层读取原始 `orca-plugin.json` 和包内资源，不会把插件改写成 `.kunx`，也不向插件开放 `window.kunGui`。仅支持本机桌面工作台，不在手机、远程浏览器或无界面 `kun serve` 中运行。

## 从本机 Orca 一键导入

在代码或写作工作台右侧点 **插件**（拼图图标）→ **从 Orca 一键导入**，也可从 **扩展 → Orca** 进入。Kun 只在点击后检查系统应用数据目录下的 `Orca/plugins`（macOS 为 `~/Library/Application Support/Orca/plugins`）。未找到时，选择 Orca 的 `plugins` 总目录，而不是某个版本子目录。

Kun 按 `<发布者>.<插件 ID>/current` 读取当前版本，校验内容哈希、清单和兼容性。确认一次后，兼容的新插件作为本地副本导入，不覆盖已有安装，不同步数据、设置、启用状态或信任授权。结果列出导入、跳过、失败数量和失败原因。新插件默认禁用；核对权限并启用后，可在卡片上打开面板或运行命令。

## 安装和恢复

1. 打开工作台右侧 **插件 → 插件市场** 或 **扩展 → Orca → 插件市场**。首次进入市场或主动刷新时访问 [官方目录](https://github.com/stablyai/orca-plugins) 和 [社区目录](https://github.com/stablyai/orca-community-plugins)。也可以选择 **导入本地文件夹**，选中直接包含 `orca-plugin.json` 的目录。
2. 默认只显示通过预检的插件。可按名称、ID、来源和分类筛选，扩展中心还可按执行方式和预检结果筛选。点击插件名查看详情及阻止原因。**通过预检不代表安全，也不代表功能已验证**。预检只比对目录记录中的下载源、最低版本、权限和贡献类型；某些插件会在检查原包或运行时被拒绝。
3. 点 **安装**。市场包只从固定仓库的指定提交拉取，社区包来自 [社区镜像](https://github.com/stablyai/orca-community-mirror)。Kun 校验 Orca 目录树哈希，再检查实际清单、入口和引用的资源。哈希用于检测内容变化，不是对发布者的安全背书。本地导入没有上游身份校验，使用所选文件的快照，不运行安装脚本。
4. 在系统对话框核对来源、插件 ID、版本、权限和哈希。安装后默认禁用。在 **已安装 → 宿主授权** 可取消不需要的权限，默认选中清单声明的权限。选择会保存在本机，允许全部取消。点 **启用**，在系统对话框核对实际授权。调整权限要先禁用再启用；未授权的调用和订阅会被拒绝，依赖这些能力的功能可能失效。这不会限制 Node 本身的系统访问。命令和面板入口会显示在插件卡片上。同一类外观以最后启用的插件为准；可分别启用 `stablyai.orca-midnight-theme`、`stablyai.orca-minimal-icons` 和 `stablyai.orca-solarized-terminal`。
5. **禁用**会撤销桥接调用，关闭面板、停止 Worker 并撤回外观。**卸载**另需确认，只删除安装副本，不修改源目录；保留该来源、ID 和内容哈希对应的专属设置及存储。刷新目录后回到「已安装」检查更新。仅支持来源和路径一致、版本号更高的市场包；本地包和旧版未记录来源路径的安装需重新安装。先禁用再更新，可回滚到上一个保留的副本。切换前须确认，切换后保持禁用且清空授权选择，数据仍按内容哈希隔离。

安装记录位于 Electron `userData/orca-extensions/installed.json`，安装副本在 `packages/`，专属数据在 `data/`。启用、恢复和打开面板时会重新检查安装副本。若报告内容已变更，请核对来源后卸载并重新安装，不要手动修改安装记录绕过校验。

## 执行方式与权限边界

| 方式 | 可使用 | 限制 |
| --- | --- | --- |
| `data` | 应用主题、终端调色板、文件和目录图标 | 每类读取首个预设，仅映射支持的十六进制颜色和 SVG 几何子集，不注入插件 CSS 或 SVG 原文；终端无色模式优先 |
| `declarative` | 状态栏文本、已登记命令、左右栏开关和打开看板 | 仅允许 `sidebar.left.toggle`、`sidebar.right.toggle`、`workspace.openBoard`，不会覆盖内置命令 |
| `sandboxed-ui` | HTML 面板、包内静态资源、受限 `window.orca` 消息桥 | 使用独立临时会话、上下文隔离和 Chromium 沙箱；禁止 Node、外部联网、跳转、弹窗和下载 |
| `trusted-worker` | JS/MJS/TS/MTS 模块默认导出 `activate(orca)`，可导出 `deactivate()`，支持命令、事件和面板通信 | **独立进程不是安全沙箱。** Node 代码可按当前系统用户权限读写文件、联网和执行命令。只启用已审查的可信代码，重启后须手动重新授权 |

支持部分 v1 旧字段和 v2 清单。当前最低版本判断使用 Orca `1.4.300` 作为兼容上限，并非对该版本全部 API 的承诺。权限按插件在主进程检查；可用方法可通过 `orca.host.has()` 探测。

- `workspace:read`：当前工作区路径、名称与标识，不是所有项目列表。`agent:read`：当前对话标识和忙闲状态，不含消息、历史或其他 Agent 列表。授权会延续到后续切换的工作区或对话。支持 `workspace.changed`、`agent.status.changed`；Worker 还需在清单中声明事件。
- `storage:own`、`settings:own`：插件专属 JSON 存储和符合清单约束的设置，合计最多 1 MiB，**不是密钥存储**。`notifications:show`：限频系统通知。
- 宿主不提供终端读写、工作区写入、启动 Agent、密钥、历史或自动化权限。未适配的贡献（例如语法包、自定义编辑器、MCP 服务器、VM 配方、快捷键）不会注册；混合插件可能只启用部分功能。宿主的权限检查不能限制受信任 Worker 直接使用 Node。

## 开发验证

在具备桌面会话的开发机上运行：

```sh
KUN_ORCA_ELECTRON_TEST=1 node_modules/.bin/vitest run src/main/orca \
  src/main/ipc/register-extension-ipc-handlers.test.ts \
  src/renderer/src/extensions/OrcaPlugins.test.ts src/renderer/src/extensions/OrcaWorkbench.test.ts \
  src/renderer/src/components/terminal/terminal-profile-launch.test.ts \
  src/renderer/src/lib/apply-theme.test.ts --testTimeout=30000
```

自动测试使用临时目录和自写插件，不运行市场中的第三方 Worker。未设置 `KUN_ORCA_ELECTRON_TEST=1` 时跳过需要真实 Electron 桌面的测试。
