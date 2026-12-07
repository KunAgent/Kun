import { expect, it } from 'vitest'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { withHarnessReadiness } from '@shared/test-support/harness-readiness'
import { modelEngineOptions } from './composer-model-engines'

it('ties each same-model switch to the verified account that listed it', () => {
  const rows = ['cursor', 'claude-code'].map((id) => {
    const mode = id === 'cursor' ? 'provider' : 'native-login'
    return withHarnessReadiness({ definition: { id, displayName: id, credentialModes: [mode], permissionModes: [],
      transport: id === 'cursor' ? 'cursor-sdk' : 'agent-sdk', modelSource: 'probe', staticModels: [], builtin: true },
      status: { harnessId: id, installed: 'yes', login: 'signed-in', checkedAt: '' } } as AdeHarnessRow,
    [{ harnessId: id, credentialMode: mode, providerId: 'work' }, { harnessId: id, credentialMode: mode, providerId: 'personal' }])
  })
  const input = { modelId: 'same', currentHarnessId: 'kun', rows, canHost: () => true,
    catalogs: { 'claude-code': { models: ['system-only'] } },
    cursorGroups: [{ providerId: 'work', label: 'Cursor Work', models: ['same'] }],
    claudeAccounts: [{ id: 'work', name: 'Claude Work', models: ['same'], credentialStatus: 'ready' as const },
      { id: 'personal', name: 'Personal', models: ['same'], enabled: false, credentialStatus: 'ready' as const }] }
  expect(modelEngineOptions(input).map(({ harnessId, account }) => [harnessId, account])).toEqual([
    ['cursor', { credentialMode: 'provider', providerId: 'work' }], ['claude-code', { credentialMode: 'native-login', providerId: 'work' }]
  ])
  expect(modelEngineOptions({ ...input, modelId: 'system-only' })).toEqual([])
})
