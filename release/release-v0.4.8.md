# Kun 0.4.8

## Windows updates and version consistency

- Synchronize the desktop and bundled Kun source release versions to 0.4.8.
- Verify the actual desktop package and bundled runtime against the intended release version before signing or publishing. A correctly named installer is no longer sufficient to pass this gate.
- Require the installed Windows payload to report the release target, and check the first automatically relaunched GUI's version. Successful upgrade tests also check that the same version is not offered again.
- Preserve the Windows launch-to-journal handoff: a recent old-version launch waits while the installer establishes its transaction, retaining recovery records and ownership checks.

If a previous Windows update keeps opening an older version, fully exit Kun and run this version's installer, then use its Start menu entry. Keep your existing sessions and settings; do not delete application data or installer recovery records.

## 中文

- 桌面端与内置 Kun 的源码版本统一为 0.4.8。
- 签名、发布前强制核对桌面主包和 runtime 的实际版本，不能仅凭安装器文件名通过验收。
- Windows 安装后的真实版本必须与发布目标一致；升级验收读取首次自动重启的 GUI 版本，并确认成功升级后不再提示更新到同一版本。
- 修复 Windows 安装交接时序：安装器建立事务记录期间，短暂启动的旧版会安全等待，保留恢复记录和所有权校验。

如果此前 Windows 升级后仍打开旧版本，请完全退出 Kun 后运行本版安装器，并从新安装器创建的开始菜单入口启动。保留现有会话和设置，不要删除应用数据或安装恢复记录。
