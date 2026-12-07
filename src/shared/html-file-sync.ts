import type { HtmlFileManifest } from '@kun/remote-protocol'

export type HtmlSyncTarget = { transport: 'relay' | 'direct'; grantId: string; name: string }
export type HtmlSyncStatus = 'pending' | 'saved' | 'cancelled'
export type HtmlSyncSelection = { root: string; path: string }
export type HtmlSyncCommand =
  | ({ action: 'prepare' } & HtmlSyncSelection)
  | ({ action: 'send'; version: string } & HtmlSyncSelection)
  | { action: 'status' | 'cancel'; offerId: string }
export type HtmlSyncPreparation = { manifest: HtmlFileManifest; offer?: { offerId: string; status: Exclude<HtmlSyncStatus, 'cancelled'> } }
export type HtmlSyncApi = {
  targets(): Promise<HtmlSyncTarget[]>
  prepare(target: HtmlSyncTarget, selection: HtmlSyncSelection): Promise<HtmlSyncPreparation>
  send(target: HtmlSyncTarget, selection: HtmlSyncSelection, version: string): Promise<{ offerId: string }>
  status(target: HtmlSyncTarget, offerId: string): Promise<{ status: HtmlSyncStatus }>
  cancel(target: HtmlSyncTarget, offerId: string): Promise<{ status: HtmlSyncStatus }>
}
export const HTML_SYNC_CHANNELS = { targets: 'mobile-link:html-sync-targets', command: 'mobile-link:html-sync-command' } as const
