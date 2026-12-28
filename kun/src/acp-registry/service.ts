import { ACP_REGISTRY_INDEX, RegistryReceipt, RegistrySelection, type RegistryIndex } from '../contracts/acp-registry.js'
import { parseRegistry } from './catalog.js'
import { installArtifact } from './artifact.js'

async function download(fetcher: typeof fetch, url: string, signal: AbortSignal, asset: boolean): Promise<Buffer> {
  const limit = asset ? 128 * 1024 * 1024 : 2 * 1024 * 1024
  let response = await fetcher(url, { signal, redirect: 'manual', credentials: 'omit' })
  // GitHub releases normally bounce once to a signed asset URL. Never forward
  // credentials, follow a registry redirect, or let an asset redirect off-site.
  if (asset && [301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel()
    const next = new URL(response.headers.get('location') ?? '')
    if (next.origin !== 'https://release-assets.githubusercontent.com' || next.username || next.password) {
      throw new Error('Untrusted GitHub release redirect')
    }
    response = await fetcher(next.href, { signal, redirect: 'manual', credentials: 'omit' })
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing registry response')
  const chunks: Buffer[] = []
  let size = 0
  try {
    if (response.status !== 200 || response.redirected || Number(response.headers.get('content-length')) > limit) {
      throw new Error('Unexpected registry response')
    }
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > limit) throw new Error('Registry response too large')
      chunks.push(Buffer.from(chunk.value))
    }
    return Buffer.concat(chunks)
  } finally { await reader.cancel().catch(() => undefined) }
}

export class AcpRegistry {
  constructor(private readonly fetcher: typeof fetch, private readonly platform?: string) {}

  async list(signal: AbortSignal): Promise<RegistryIndex> {
    const bytes = await download(this.fetcher, ACP_REGISTRY_INDEX, AbortSignal.any([signal, AbortSignal.timeout(10000)]), false)
    return parseRegistry(JSON.parse(bytes.toString('utf8')), this.platform)
  }

  async prepare(input: unknown, dataDir: string, signal: AbortSignal): Promise<RegistryReceipt> {
    const selection = RegistrySelection.parse(input)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(50000)])
    // No URL, command, args, destination or expected archive hash from the client.
    const { agents } = await this.list(deadline)
    const agent = agents.find(row => row.id === selection.id && row.version === selection.version && row.fingerprint === selection.fingerprint)
    const option = agent?.options.find(item => item.kind === selection.kind)
    if (!agent || !option || option.unsupported) throw new Error('Unsupported or changed ACP Registry entry')
    const { kind, source, args, sha256 } = option
    let command = option.command
    if (kind === 'binary') {
      if (!sha256) throw new Error('Missing ACP checksum')
      const bytes = await download(this.fetcher, source, deadline, true)
      deadline.throwIfAborted()
      command = await installArtifact(dataDir, bytes, sha256, source.endsWith('.zip'), command)
    }
    return RegistryReceipt.parse({ id: agent.id, version: agent.version, kind, source, args, command, sha256 })
  }
}
