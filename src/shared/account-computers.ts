export const REMOTE_MACHINE_LIMIT = 'remote_machine_limit'

export type AccountComputer = {
  id: string
  name: string
  platform: string
  enabled: boolean
  withinQuota: boolean | null
  online: boolean | null
}

export type AccountComputersStatus = {
  devices: AccountComputer[]
  /** A legacy device list is read-only and has no account management quota. */
  quota: { used: number; limit: number } | null
  currentId: string
}

export type AccountComputersApi = {
  list(): Promise<AccountComputersStatus>
  addCurrent(): Promise<void>
  remove(id: string): Promise<void>
}

export const ACCOUNT_COMPUTERS_CHANNELS = {
  list: 'account-computers:list',
  addCurrent: 'account-computers:add-current',
  remove: 'account-computers:remove'
} as const
