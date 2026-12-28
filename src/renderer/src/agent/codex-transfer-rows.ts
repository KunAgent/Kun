/** Shared by the live Agent Perspective and the persisted trajectory inspector. */
export function codexTransferRows(value: unknown, t: (key: string) => string): Array<[string, string]> {
  if (!value || typeof value !== 'object') return []
  const { strategy, reason, fullBytes, sentBytes, incrementalBytes, prepareMs, compressMs, connectMs, firstEventMs } =
    value as Record<string, unknown>
  if (typeof strategy !== 'string' || typeof reason !== 'string' ||
      typeof fullBytes !== 'number' || typeof sentBytes !== 'number') return []
  const rows: Array<[string, string]> = [
    [t('agentPerspectiveCodexTransfer'), `${strategy} · ${reason}`],
    [t('agentPerspectiveRequestBytes'), `${sentBytes.toLocaleString()} / ${fullBytes.toLocaleString()} B`]
  ]
  if (typeof incrementalBytes === 'number') rows.push([t('agentPerspectiveDeltaBytes'), `${incrementalBytes.toLocaleString()} B`])
  if (typeof prepareMs === 'number') rows.push([t('agentPerspectivePrepareRequest'), `${prepareMs} ms`])
  if (typeof connectMs === 'number') rows.push([t('agentPerspectiveWsHandshake'), `${connectMs} ms`])
  if (typeof compressMs === 'number') rows.push([t('agentPerspectiveCompressRequest'), `${compressMs} ms`])
  if (typeof firstEventMs === 'number') rows.push([t('agentPerspectiveFirstEvent'), `${firstEventMs} ms`])
  return rows
}
