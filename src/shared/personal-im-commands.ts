export type ImBinding = { command: string; id: string; digest: string }
export type ImPolicy = { revision?: string; knowledge?: boolean; selected: string[]; allowed: string[]; bindings: ImBinding[]; commands: boolean }
export type ImControl = { action: 'options' | 'configure' | 'simulate' | 'citation'; nodeId?: string; mountId?: string; connectionId: string; policy?: ImPolicy; workflowId?: string; input?: string }
export type ImOptions = { status: 'options'; policy: ImPolicy; libraries: { id: string; title: string; status: string; indexedAt?: string; unreadable?: number }[];
  citations: { mountId: string; nodeId: string; title: string; location: string }[];
  runs: { id: string; status: string }[];
  workflows: { id: string; name: string; digest: string }[]; preview?: string; pending: number }
