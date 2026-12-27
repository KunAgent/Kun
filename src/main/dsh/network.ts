import { get } from 'node:https'
import { classifyBrowserUseAddress, resolveBrowserUseNetworkTarget } from '../browser-use/network-policy-destination'

// Pin the socket to a vetted address. No redirects, cookies, proxy credentials or npmrc.
export async function publicTarget(raw: string) {
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash)
    throw Error('Expected public HTTPS on port 443')
  const { addresses } = await resolveBrowserUseNetworkTarget(url, { mode: 'public' })
  if (!addresses.length || addresses.some((a) => !classifyBrowserUseAddress(a.address).publicUnicast))
    throw Error('Non-public address')
  return { url, address: addresses.find((a) => a.family === 4) ?? addresses[0] }
}
export async function download(raw: string, max: number) {
  const { url, address } = await publicTarget(raw)
  return new Promise<Buffer>((resolve, reject) => {
    const request = get(
      url,
      {
        agent: false,
        family: address.family,
        lookup: (_host, _options, cb) => cb(null, address.address, address.family),
        signal: AbortSignal.timeout(25000),
        headers: { 'User-Agent': 'Kun-DSH-Market', 'Accept-Encoding': 'identity' }
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.destroy()
          reject(Error(`HTTP ${response.statusCode}`))
          return
        }
        const parts: Buffer[] = []
        let size = 0
        response
          .on('error', reject)
          .on('data', (part: Buffer) => {
            size += part.length
            if (size > max) response.destroy(Error('DSH download too large'))
            else parts.push(part)
          })
          .on('end', () => resolve(Buffer.concat(parts)))
      }
    )
    request.on('error', reject)
  })
}
