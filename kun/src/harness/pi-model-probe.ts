import { harnessExecutableIdentity } from './harness-executable-identity.js'
import type { HarnessDefinition } from '../contracts/harness.js'
import type { HarnessModelCatalog } from '../contracts/harness-models.js'
import { resolveExecutable } from '../process/owned-process.js'
import { harnessExecutableEnv } from './harness-executable-env.js'
import { probePiHandshake } from './pi-handshake-probe.js'
import { nativeHarnessCredentialEnv, resolveHarnessSecretEnv, type HarnessSecretRefResolver } from './harness-secret-env.js'
import { readinessFingerprint } from './harness-readiness-profile.js'
import { SharedModelProbes } from './shared-model-probes.js'
import { raceProbeAbort } from './probe-abort.js'

/** Pi model discovery uses only get_state/get_available_models; never a prompt. */
export class PiModelProbe {
  private revision = 0
  private readonly probes = new SharedModelProbes<string[]>()
  invalidate(): void { this.revision++; this.cache.clear(); this.probes.clear() }
  private cache = new Map<string, { key: string; models: string[]; expires: number }>()
  constructor(private readonly deps: {
    binaryPath?: (id: string) => string | undefined
    resolveSecretEnv?: HarnessSecretRefResolver
    probe?: typeof probePiHandshake
    /** Receives each successful listing, e.g. to keep it across restarts. */
    onCatalog?: (definition: HarnessDefinition, catalog: HarnessModelCatalog) => void
  } = {}) {}

  peek(definition: HarnessDefinition): string[] | undefined {
    const cached = this.cache.get(definition.id)
    return cached && cached.expires > Date.now() && cached.key === this.key(definition) ? cached.models : undefined
  }

  async probe(definition: HarnessDefinition, signal?: AbortSignal): Promise<string[]> {
    if (signal?.aborted) return []
    const key = this.key(definition)
    const cached = this.cache.get(definition.id)
    if (cached && cached.expires > Date.now() && cached.key === key) return cached.models
    return this.probes.run(key, signal, async shared => {
      const bounded = AbortSignal.any([shared, AbortSignal.timeout(20_000)])
      const secret = await raceProbeAbort(resolveHarnessSecretEnv(definition, this.deps.resolveSecretEnv), bounded)
      const env = { ...definition.launch?.env, ...secret,
        ...nativeHarnessCredentialEnv(definition, { ...process.env, ...definition.launch?.env, ...secret }) }
      const candidate = this.deps.binaryPath?.(definition.id) ?? definition.launch?.command ?? definition.detect?.command
      if (!candidate) return []
      const command = await raceProbeAbort(resolveExecutable(candidate, { env: { ...harnessExecutableEnv(), ...env } }), bounded)
      if (!command) return []
      const result = await raceProbeAbort((this.deps.probe ?? probePiHandshake)(definition, command, {
        signal: bounded, env, includeModels: true, resolveSecretEnv: this.deps.resolveSecretEnv
      }), bounded)
      if (!result.ok || bounded.aborted || this.key(definition) !== key) return []
      const models = result.models ?? []
      this.cache.set(definition.id, { key, models, expires: Date.now() + 60_000 })
      if (models.length > 0) this.deps.onCatalog?.(definition, { models, modelInfo: [] })
      return models
    }).catch(() => [])
  }
  private key(definition: HarnessDefinition): string {
    return `${this.revision}:${harnessExecutableIdentity(this.deps.binaryPath?.(definition.id) ?? definition.launch?.command)}:` + readinessFingerprint({ options: {}, definition,
      route: { harnessId: definition.id, credentialMode: 'native-login', model: 'default' },
      secretEnv: {}, command: this.deps.binaryPath?.(definition.id) ?? definition.launch?.command })
  }
}
