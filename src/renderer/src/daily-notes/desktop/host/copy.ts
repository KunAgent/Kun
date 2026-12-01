/**
 * User-facing text for the desktop host. Machine codes and raw IPC text never
 * reach the screen; each notice maps to one sentence in the current locale.
 */
import type { OrganizationNotice } from './organization-bridge'

export type HostCopy = {
  original: string
  organizationUnavailable: string
  organizationBlocked: string
  organizationUnreadable: string
  organizationConflict: string
  organizationRejected: string
  listChanged: string
  staleScope: string
  partial: string
  windowUnavailable: string
  windowUnsupported: string
  batchFailed: (days: number) => string
  adopt: string
  adopted: string
  localOnly: string
  cloudReadOnly: string
}

const en: HostCopy = {
  original: 'Note source',
  organizationUnavailable: 'Lists and tags are unavailable in this notebook. Tasks stay as they are.',
  organizationBlocked: 'Finish or resolve the open draft before changing an assignment.',
  organizationUnreadable: 'Unable to read the local lists. Nothing was changed.',
  organizationConflict: 'The list or tag changed elsewhere. Showing the saved version.',
  organizationRejected: 'That change is not allowed by the local list store.',
  listChanged: 'This task moved to another list already. Reload the details and try again.',
  staleScope: 'The notebook changed. This result was discarded.',
  partial: 'Part of the change was saved. The details show what the local store kept.',
  windowUnavailable: 'This window cannot switch presentation right now.',
  windowUnsupported: 'Window presentation switching is not supported here.',
  batchFailed: days => `${days} day${days === 1 ? '' : 's'} could not be read; showing the rest.`,
  adopt: 'Save this task as a list item',
  adopted: 'Task saved with a stable id.',
  localOnly: 'Local lists',
  cloudReadOnly: 'Reading only'
}

const zh: HostCopy = {
  original: '日记原文',
  organizationUnavailable: '这个笔记本暂时读不到清单和标签，任务保持原样。',
  organizationBlocked: '请先保存或处理当前手稿，再修改归类。',
  organizationUnreadable: '无法读取本机清单，未做任何修改。',
  organizationConflict: '清单或标签已在别处变化，显示的是已保存的版本。',
  organizationRejected: '本机清单存储不接受这次修改。',
  listChanged: '这个任务已经在别的清单里，请刷新详情后重试。',
  staleScope: '笔记本已切换，这次结果已丢弃。',
  partial: '部分修改已保存，详情显示本机清单实际保留的内容。',
  windowUnavailable: '当前窗口无法切换呈现方式。',
  windowUnsupported: '此窗口不支持切换呈现方式。',
  batchFailed: days => `有 ${days} 天读取失败，其余任务照常显示。`,
  adopt: '收纳为清单任务',
  adopted: '任务已保存并带上稳定编号。',
  localOnly: '本机清单',
  cloudReadOnly: '只读状态'
}

export function hostCopy(locale?: string): HostCopy {
  return (locale ?? '').toLowerCase().startsWith('zh') ? zh : en
}

export function organizationNoticeText(notice: OrganizationNotice, copy: HostCopy): string {
  switch (notice.kind) {
    case 'blocked':
      return copy.organizationBlocked
    case 'unreadable':
      return copy.organizationUnreadable
    case 'conflict':
      return copy.organizationConflict
    case 'rejected':
      return copy.organizationRejected
    case 'stale-move':
      return copy.listChanged
    case 'stale-scope':
      return copy.staleScope
    case 'partial':
      return copy.partial
    default:
      return copy.organizationUnavailable
  }
}
