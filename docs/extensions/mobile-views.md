# 原生移动端插件预览

扩展可以在已有的视图声明中添加 `mobile`，让 KunApp 提供原生预览。桌面入口仍是必填项，原有行为不变。维护中的示例见 `examples/extensions/workspace-dashboard/kun-extension.json`。

```json
{
  "id": "dashboard",
  "title": "工作区仪表盘",
  "entry": "dist/webview/index.html",
  "mobile": {
    "version": 1,
    "description": "原生移动端预览",
    "blocks": [
      { "id": "scope", "type": "stat", "label": "范围", "value": "工作区" },
      { "id": "detail", "type": "toggle", "label": "详情", "initial": false },
      { "id": "layout", "type": "choice", "label": "布局", "initial": "compact",
        "options": [{ "value": "compact", "label": "紧凑" }] }
    ]
  }
}
```

第 1 版支持 `text`、`stat`、`toggle` 和 `choice`。开关和选项只保存在本次预览的本地状态中；关闭面板即重置，不写入配置，也不调用命令。声明展示的是随包分发的内容，不是实时工作区数据。插件应准确标注静态信息；刷新面板只会重新读取声明。

每个预览可包含 1–24 个内容块。块 ID 必须是唯一的小写本地 ID，最长 64 个字符；标签最长 128 个字符，文本最长 2,000 个字符，统计值最长 256 个字符，说明最长 1,000 个字符。选择块可有 1–12 个选项，选项值必须唯一，且必须包含初始值。禁止 NUL 字符、未知字段、脚本、HTML 内容块、可执行 URL 字段、回调及命令或操作声明。看起来像 HTML 的文字仍按普通文本显示。打开预览不会启动桌面 WebView、扩展会话或插件 Host。

已安装的插件必须启用并兼容，且已取得原有视图权限；手机端还需单独获得 `extensions.read`。现有的 `plugin.catalog` 会标注原生预览，`plugin.view` 返回校验后的 `content`。声明缺失、无效、插件禁用、不兼容或未授权时，均不会提供原生预览。未声明 `mobile` 的视图对旧调用方仍返回 `desktop_only`。协议版本和操作名不变；更新后的客户端使用向后兼容的 `@kun/remote-protocol` 0.29 schema。

可运行 `npm run check:extension-schema`、扩展 API 的 manifest/mobile-view 测试及 `kun/src/remote/authorization/scoped-adapters.test.ts` 进行验证。KunApp 在展示前会再次校验响应，并在账号、电脑、插件版本或授权变化时丢弃过期结果。原生设备和打包验证需另行执行。
