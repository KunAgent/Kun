// A content identifier, not an authorization check. Canonicalize property order after JSON transport.
export function designPatternHash(value: {
  version: 1
  mode: 'auto' | 'manual'
  scope: 'html'
  cards: readonly { id: string; revision: number; body: string; checks: string[]; states: string[]; reason: string }[]
}): string {
  const { version, mode, scope } = value
  const cards = value.cards.map(({ id, revision, body, checks, states, reason }) =>
    ({ id, revision, body, checks, states, reason }))
  const data = JSON.stringify({ version, mode, scope, cards })
  let hash = 2166136261
  for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(16).padStart(8, '0')
}
