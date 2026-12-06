# Kun 0.4.9

0.4.9 为桌面待办加入清单、分组和标签。开启托管模式后，可以在话题简报里查看进度和待确认事项；输入区也能更快切换 Agent 和调整推理档位。

## ✨ 新功能

- **桌面待办与清单**：从每日待办小窗展开桌面待办，用清单、分组和标签整理任务，按「今天」「未来 7 天」或「收集箱」查看。在列表、四象限和日历之间切换，移动清单后也可撤销，不必改动任务日期或子待办。
- **托管模式与话题简报**：为支持的会话开启「托管模式」后，Kun 可把任务交给隔离工作区中的协作者，并在简报中集中显示目标、进展、下一步和待你确认的事项。代码变更只有在检查及验收通过后才会合入本地，不会自动推送。
- **Agent 与推理控制**：可以在输入区的模型选择器中切换已就绪的 Agent，并用独立滑块调整当前模型支持的推理档位。在兼容的会话中切换 Agent 时，输入区会显示交接提示，并提供切回入口。
- **待办附件与同步**：待办详情可以添加图片和文件，并预览图片或另存附件。具备待办云同步权限并主动开启同步后，可在受支持的客户端同步待办及符合限制的附件；遇到同步冲突，可以选择保留本机编辑或云端版本。
- **Agent 私聊与协作**：在私聊中可以查看单轮运行过程，或在 Agent 回复时补充指令。房间中的审批与确认集中到同一个入口，可以直接跳到对应事项。
- **长期记忆管理**：在 Agent 私聊的信息面板中可以查看、编辑或删除长期记忆，不影响原聊天消息。Agent 的「整理记忆」功能会生成待审核的合并建议，不会直接替换已保存的记忆。
- **HTML 同步到手机**：从项目文件预览的菜单将 HTML 文件和可共享的本地资源发送给已配对、已授权的手机。手机确认保存后可离线阅读，不会生成公开链接。

## 🐛 修复与改进

- **远程桌面连接**：新的授权会话不再沿用上次连接过期的等待时间；屏幕共享结束时，会取消仍在启动的输入控制。
- **长会话与恢复**：当工具输出挤满加载窗口时，保留当前轮的起点和最新回复；修正恢复回复时可能丢失部分重复开头文字的问题。
- **排队消息状态**：运行时暂停队列时，输入区将尚未发出的消息正确显示为暂停，避免误以为它们还在发送。
- **文本文件预览**：可从预览底部的编码菜单用另一种编码重新打开文本文件，方便处理乱码。

## 兼容与隐私提示

桌面待办的清单归属、分组和标签只保存在本机，不会随待办云同步。未开启同步时，仍可以在本机编辑待办和使用附件。

---

## English

Kun 0.4.9 adds lists, groups, and tags to desktop to-dos. Turn on Autopilot to follow progress and see what needs your decision in the Topic Brief. The composer also makes it easier to switch Agents and adjust reasoning effort.

### Features

- **Desktop to-do lists**: Expand the Daily Notes window to organize tasks into lists, groups, and tags. Show Today, Next 7 days, or Inbox. Switch between List, Quadrants, and Calendar, and undo moves between lists without changing dates or subtasks.
- **Autopilot and Topic Brief**: Turn on Autopilot in supported conversations to let Kun delegate tasks to workers in isolated workspaces. Track the goal, progress, next steps, and requests for your input in the brief. Code changes are only integrated locally after checks and review pass. Kun never pushes them automatically.
- **Agent and reasoning controls**: Switch between ready Agents in the composer's model picker and use the separate slider to choose a reasoning level supported by the current model. Switching Agents in a compatible conversation shows a handoff notice with an option to switch back.
- **To-do attachments and sync**: Add images or files to task details, preview images, and save copies of attachments. If your account has to-do sync access and you turn it on, supported clients can sync your tasks and eligible attachments. When there is a conflict, choose which version to keep.
- **Agent direct chats and collaboration**: Inspect individual runs in an Agent direct chat or add instructions while the Agent is replying. A shared approvals area in rooms groups pending approvals and confirmations and links to the corresponding items.
- **Long-term memory management**: View, edit, or delete long-term memories from the info panel in an Agent direct chat without changing the original messages. The memory tidy-up action proposes merges for review instead of replacing saved memories on its own.
- **Sync HTML to your phone**: From the project file preview menu, send an HTML file and eligible local resources to a paired and authorized phone. Once the phone confirms the save, you can read the copy offline. No public link is created.

### Fixes and improvements

- **Remote desktop connections**: A newly authorized session no longer inherits an expired setup deadline. Ending screen sharing cancels any pending input-control startup.
- **Long conversations and recovery**: Keep the current turn's starting point and latest reply visible when tool output fills the loading window. Recovery also preserves repeated opening text that could previously be dropped.
- **Queued message status**: Unsent messages are marked as paused when the runtime pauses the queue, rather than appearing to still be in flight.
- **Text file previews**: Reopen a text file using a different encoding from the preview status bar to make garbled text readable.

### Compatibility and privacy notes

Desktop list assignments, groups, and tags stay on this device and are not included in to-do sync. You can still edit tasks and use attachments locally with sync turned off.

[Full changelog](https://github.com/KunAgent/Kun/compare/v0.4.8...v0.4.9)
