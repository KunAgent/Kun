export function orcaAvailable(): boolean {
  return typeof window !== 'undefined' && !window.kunGui?.isRemoteWeb && typeof window.kunGui?.orcaPlugins === 'function'
}
