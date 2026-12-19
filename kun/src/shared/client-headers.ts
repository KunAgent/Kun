/** Only Kun account/relay services and the first-party public feeds receive
 * this metadata. In particular, never label proxy, model or LAN requests. */
export function desktopClientHeaders(
  target: string,
  getVersion: () => string,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  let url: URL
  try { url = new URL(target) } catch { return {} }
  if (!['https:', 'wss:'].includes(url.protocol) || url.username || url.password) return {}
  const api = url.origin === 'https://api-kun-server.com' || url.origin === 'wss://api-kun-server.com'
  const feed = ['https://www.kun-agent.com', 'https://kun-agent.com', 'https://deepseek-gui.com'].includes(url.origin)
    && (url.pathname.startsWith('/api/r2/') || url.pathname === '/api/models')
  if (!api && !feed) return {}
  const version = getVersion()
  const os = platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : platform === 'linux' ? 'linux' : null
  if (!os || !version || version.length > 80 || !/^[0-9A-Za-z.+-]+$/.test(version)) return {}
  return { 'X-Kun-Client': 'desktop', 'X-Kun-Version': version, 'X-Kun-Platform': os }
}
