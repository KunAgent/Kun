# 在 Kun 里做参数化 3D 零件

想让孔径、板厚和孔距可修改，选 **Sculta 参数化模型**；想快速布置房间、摆放家具，仍用 Kun 原有的基本体场景。已有 GLB、内嵌资源的 glTF、OBJ、STL 可继续作为模型导入，不会被自动逆向成参数化零件。

## 试做一块五孔安装板

1. 在 Kun **桌面端**的作品库选好本地项目，点「新建参数化 3D 模型」。已有设计画布也能从工具栏新建。若手头有 UTF-8 的 `.sculta` 文件，改选「导入 3D 模型…」。
2. 点「查看 3D」。首次使用点「启用或修复 Sculta」，在系统对话框中确认「下载并启用」。约 1.3 MB，只在确认后从 npm 下载。取消不会删除画板，仍可保留或导出源码；已启用后，打开参数化画板会在本机重建。
3. 在「参数」里把 `width` 从 `80` 改成 `96`，点「重建预览」。部件 `plate` 应从 **80 × 48 × 8 mm** 变为 **96 × 48 × 8 mm**。四角孔跟着板宽移动，中心孔直径仍是 16 mm。拖动旋转、右键平移、滚轮缩放，检查孔是否贯穿。
4. 点「保存新版本」保留可编辑的源码，不覆盖上一版。重建失败时保留上一次成功的模型并标出预览未更新；修正报错后重建，或点「恢复已保存的源码」。旧预览不能冒充当前草稿保存或导出为几何文件。

也可以直接在代码工作台描述需求：

> 用 Sculta 在设计画布做一个 80 × 48 × 8 mm 的安装板，中心通孔直径 16 mm，四角各一个直径 5 mm 的通孔，孔心距左右边 10 mm、前后边 9 mm。竖边倒角，把板宽、板深、厚度和两种孔径都留成参数。

`design_open` 在本地引擎可用时先检查同批次的参数化画板，再写入文件，并返回部件尺寸、闭合数量和警告。编译失败不会用这批画板覆盖原作。没有引擎时只交付源码，明确标注几何未经验证，不会代为安装。

## 从设计助手到 Bambu Studio

在桌面端打开 **更多 → 产物**，选好目标项目，在「3D 打印」中选择：

- **描述零件**：在独立会话里填入一条可编辑的草稿。补上用途、尺寸、孔位和希望保留的结构，确认后再发送。
- **从五孔安装板开始**：直接打开上面的示例，适合先试改一个参数。
- **导入 .sculta…**：选择本机参数化源码。其他模型仍走普通「导入 3D 模型」入口。

在聚焦画布中，宽窗口可并排查看模型、参数和设计助手；窄窗口点标题栏的对话按钮展开助手。建议只填入输入框，不会自动发送。收起面板保留草稿。请先保存或恢复本地修改，再让助手基于最新版本修改；发送时如果切换了画板或版本，核对目标后重新发送。要精确指定某个新尺寸，也可以直接在参数面板修改。

点助手里的 **本地检查模型（只读）**，不会发送消息、改动草稿或创建版本。内置五孔板会核对孔间和孔边净距、孔位干涉及网格拓扑。自定义模型的孔位和壁厚未检查，请在切片前自行核实。直接在输入框发送文字仍走修改流程。

1. 重建预览并保存新版本。确认模型尺寸、单位和网格闭合后，点 **准备打印**。生成中的版本、旧预览、未保存修改和检查不通过的模型不能从这里交给 Studio。保存对话框打开期间如果源码变化，请重新打开最新版本再导出。
2. 默认选 **3MF**，也可选 **STL**。点「在 Bambu Studio 中打开」后，先在本机选择新文件名并保存。文件只包含模型，不含打印配置或切片指令。仅需文件时可只导出。
3. 未找到 Studio 时，文件仍在本机，可定位文件、重试检测或手动选择已安装的应用。文件被改写或移走后请重新导出。Kun 只请求系统打开刚保存的模型，**不连接打印机、不切片、不发送打印任务**。
4. 在 Studio 核对机型、喷嘴、打印板、耗材和比例。切片后检查逐层预览、支撑和孔位，确认打印板清空，再由你决定是否发送。

## 怎样写可编辑的源码

在「源码」中可以直接修改公式或几何。下面是内置示例的几何部分：

```text
units("mm")
width = 80
depth = 48
thickness = 8
bore = 16
bolt = 5
x = width/2 - 10
y = depth/2 - 9
plate = box(width,depth,thickness)
  | bevel(vertical,4,segs=5)
  | cut(cyl(bore/2,thickness+2,segs=48))
  | cut(cyl(bolt/2,thickness+2), at=[(-x,-y,0),(-x,y,0),(x,-y,0),(x,y,0)])
```

- Sculta 默认毫米、Z 轴向上，基本体居中；`cyl` 的第一个参数是**半径**。这里切刀比板厚多 2 mm，避免端面与板面重合。不同于 Kun 家具场景的米制、Y 轴向上。
- 单独一行的数值赋值会成为输入框（最多 32 个）。`x`、`y` 这类公式不被替换，改 `width` 后仍由引擎计算。多个具名部件一并输出，只做中间计算的几何用下划线开头命名。
- 源码须自包含，最多 32,768 个 UTF-16 代码单元。不支持引入其他文件；`load`、`import`、`load_scene`、`load_solid`、`include` 等调用即使写在注释里也会被保守拦截。

## 该导出什么

| 用途 | 格式 | 说明 |
| --- | --- | --- |
| 以后继续改参数 | `.sculta` | 纯文本源码；无引擎时也可导出符合输入限制的草稿。 |
| 三维展示或交给其他应用 | GLB | 生成整个场景的网格，非参数化源文件。 |
| 交给切片软件 | 3MF、STL | STL 本身不标单位，Kun 将顶点坐标换算为毫米。 |
| 与 CAD 交换 | STEP | 由 Sculta 生成，不包含 Kun 参数面板或原生特征历史；请在目标 CAD 中复核。 |
| 发给不装 Kun 的人旋转查看 | 画板导出 HTML | 先保存新版本，再从画布导出。内嵌 GLB 和离线查看器，不包含 Sculta 源码或引擎。 |

面板按部件显示 XYZ 尺寸、三角面数、闭合检查和亏格。**闭合不等于可制造**：STL、3MF、STEP 要求各部件通过闭合检查，仍应复核壁厚、比例、孔位公差、部件间干涉及切片结果。这里没有实现装配约束求解、任意网格的特征恢复或有机雕刻，也没有把 STEP 接入导入器。

## 接入选择与运行边界

- 调研基线是 [Sculta v0.5.0 源码](https://github.com/wrong-nebula/sculta/tree/v0.5.0) 和 [sculta-3d@0.5.0 发布包](https://www.npmjs.com/package/sculta-3d/v/0.5.0)。它适合把文本描述的尺寸、布尔运算和倒角变成可检查的几何。Kun 继续负责对话、画布、Three.js 预览、版本和导出交互，不需要另做一个 CAD 工作台。
- [Sculta 的许可](https://github.com/wrong-nebula/sculta/blob/v0.5.0/LICENSE)为 GPL-3.0-or-later，和 [Kun 的 PolyForm Noncommercial 许可](../LICENSE)不同。本次不把引擎作为 Kun 依赖打包或直接链接进应用。用户选择下载上游独立 CLI，保留上游 LICENSE 和 README，通过标准输入和输出文件交互。若改为捆绑、修改或再分发，需重新评估许可义务。
- 画板只存惰性 JSON，`objects`、`model`、`sculta` 三选一。可选引擎位于 Kun 用户数据目录的 `toolchains/sculta/0.5.0/`，不依赖工作区或系统 PATH。安装时校验固定包长度和 SHA-512，运行前复核文件摘要，只在私有临时目录执行已校验的文件；不运行 npm 安装脚本。遇到文件损坏时可重新点「启用或修复 Sculta」。
- 本地预览与导出不需要上传源码。聊天时发送给模型的内容仍取决于会话使用的模型和权限。远程客户端不能直接调用 Sculta 安装、预览或导出 IPC。
- 执行采用受限子进程、严格模式和全场景导出。单次上限为 15 秒、1 MiB 诊断、32 MiB 结果、500 个具名部件、合计 100 万个三角面。过于复杂时先降低 `segs` 或拆分画板。Node 权限限制用于收窄文件访问范围，并不等价于操作系统级虚拟机隔离。

## 开发验证

默认测试不联网。要覆盖真实引擎，准备固定版本的官方 `.tgz` 及其解包目录（后者形如 `/tmp/toolchains/sculta/0.5.0/bin/sculta.mjs`）。在仓库根目录，用支持 `--permission` 的 Node 运行：

```sh
KUN_SCULTA_TEST_ARCHIVE=/tmp/sculta-3d-0.5.0.tgz node_modules/.bin/vitest run \
  src/main/services/bambu-studio.test.ts src/main/services/design-sculta.test.ts src/main/services/design-model-file.test.ts \
  src/main/services/design-export.test.ts src/renderer/src/components/design/model-3d/ScultaViewer.test.ts \
  src/renderer/src/components/design/BoardAssistant.test.ts src/renderer/src/design/focused-board-turn.test.ts --maxWorkers=1
(cd kun && KUN_SCULTA_TEST_DIR=/tmp/toolchains/sculta node_modules/.bin/vitest run \
  src/services/sculta-cli.test.ts src/shared/design-3d.test.ts \
  src/adapters/tool/design-open-tool.test.ts src/loop/design-mode.test.ts --maxWorkers=1)
```

桌面验收还应在独立用户数据目录中走一遍「取消启用 → 启用 → 改参数 → 错误恢复 → 保存新版本 → 导出」，验证旧版仍可打开，并在没有 Kun 预加载脚本和网络的窗口中打开导出的 HTML。不要用开发者日常配置做安装或损坏恢复测试。
