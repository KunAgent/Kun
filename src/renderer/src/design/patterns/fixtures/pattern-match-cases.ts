// Frozen, anonymized brief pairs for the deterministic selector. `off` is the no-pattern
// control on the same input; this fixture contains no model outputs or interaction scores.
export const pilotCases = [
  { id: 'quota-ch', brief: '重设计模型来源选择器，刷新失败时还能看到上次的额度和时间。', expected: 'source-quota' },
  { id: 'quota-en', brief: 'Redesign the model picker to show balance in the original currency and let me switch sources.', expected: 'source-quota' },
  { id: 'quota-local', brief: '只重做当前选区内的供应商切换行：余额未知和已耗尽要区分，输入框高度不变。', expected: 'source-quota' },
  { id: 'quota-recovery', brief: 'In the provider dropdown, show a stale quota separately from an exhausted quota and do not switch on retry.', expected: 'source-quota' },
  { id: 'evidence-ch', brief: '设计检索结果的证据面板，折起后也显示是否有截断。', expected: 'run-evidence' },
  { id: 'evidence-en', brief: 'Show evidence for a tool run, with an entry for investigating partial results.', expected: 'run-evidence' },
  { id: 'evidence-local', brief: '在现有执行结果区内展示证据和过程，保持其他模块原样。', expected: 'run-evidence' },
  { id: 'evidence-recovery', brief: 'Redesign the retrieval evidence panel to show truncation and distinguish partial results from failures.', expected: 'run-evidence' },
  { id: 'review-ch', brief: '为交付验收设计通过和要求补充：执行状态不能替代验收决定。', expected: 'review-decision' },
  { id: 'review-en', brief: 'Design a handoff review card to approve or request changes; preserve the draft on request changes.', expected: 'review-decision' },
  { id: 'review-local', brief: '只重做评审结果区，展示未验证的证据；执行失败时不能通过。', expected: 'review-decision' },
  { id: 'review-validation', brief: 'The review panel needs an explicit decision and the verification boundary before anyone can approve.', expected: 'review-decision' },
  { id: 'artifact-ch', brief: '附件卡可以折叠，折叠时还要显示计数；预览不能触发折叠。', expected: 'artifact-disclosure' },
  { id: 'artifact-en', brief: 'Make the artifact card expandable but keep its summary present after collapse.', expected: 'artifact-disclosure' },
  { id: 'artifact-local', brief: '只重做交付物卡片的展开行为：单件默认预览，多件折叠时仍可见数量摘要。', expected: 'artifact-disclosure' },
  { id: 'artifact-focus', brief: 'Create a collapsible attachment list with a preview action distinct from expanding the list.', expected: 'artifact-disclosure' },
  { id: 'negative-icon', brief: '模型来源额度选择器仅更换图标，保持布局和交互不变。', expected: undefined },
  { id: 'negative-copy', brief: 'Just change the wording in the review panel about execution and approve; nothing else.', expected: undefined },
  { id: 'negative-report', brief: '做一个只读额度报表，列出模型来源和余额，不需要切换。', expected: undefined },
  { id: 'negative-no-qualifier', brief: 'Redesign the provider dropdown so switching between available accounts is clearer.', expected: undefined },
  { id: 'negative-page', brief: '设计图书馆开放时间页面，展示地址和开闭馆通知。', expected: undefined },
  { id: 'negative-output', brief: '输出纯 SVG：附件卡可展开，显示列表和预览。', expected: undefined },
  { id: 'negative-forbidden', brief: '执行结果展示诊断过程，但不展示证据。', expected: undefined },
  { id: 'negative-context', brief: 'Update the checkout address form.\n> Old mockup: provider dropdown shows quota.', expected: undefined }
] as const

export const extensionCases = [
  { id: 'order-filter', positive: '设计电商订单列表的状态和日期筛选，无结果可以清除。', negative: '做订单列表的只读报表，展示状态和日期，不加筛选。' },
  { id: 'selection-feedback', positive: 'Add selection feedback with reduced motion to the segmented control.', negative: '设计选项卡的文字层级，不要选中反馈动画。' },
  { id: 'context-toolbar', positive: '为表格多选添加上下文工具栏，批量操作作用于选区。', negative: '用固定导航替代表格的批量操作栏，不要随选区变化。' },
  { id: 'direction-comparison', positive: 'Compare design directions using the same brief and document the trade-offs.', negative: '给这次设计方向展示取舍，只要一个方案，不用比较。' },
  { id: 'feature-hierarchy', positive: '用主页功能卡网格做主次布局，突出目前最重要的功能。', negative: '给功能卡等权网格，不强调主次。' },
  { id: 'live-status', positive: '给同步任务加状态指示，显示离线、重连和未知。', negative: '给服务页面放静态品牌徽标，不显示在线状态指示。' },
  { id: 'local-hero', positive: '为落地页提供局部主视觉和静态替代。', negative: '数据落地页不要装饰和局部主视觉，只保留原来的信息。' },
  { id: 'metric-trend-chart', positive: '设计现金流趋势面积图卡，支持切换周期与区间刷选，悬停对比上期差值。', negative: '做收入纯数字卡片，只要总金额，不要图表，不加交互。' },
  { id: 'breakdown-composition-chart', positive: '设计支出分类拆解图表卡，展示各分类占比与图例汇总，点击聚焦单一分段。', negative: '展示本月支出总计，不分分类，不要拆解和堆叠图。' },
  { id: 'target-progress-chart', positive: '设计季度销售目标进度卡，追踪达成率与剩余差额，区分预警和超支阈值。', negative: '展示季度销售额明细，不设目标值，不要进度条。' }
] as const
