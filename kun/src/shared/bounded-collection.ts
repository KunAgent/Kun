/** Small LRU helpers for capping per-thread in-memory tracking maps and sets. */
export function touchBoundedMap<K, V>(map: Map<K, V>, key: K): V | undefined {
  const value = map.get(key)
  if (value !== undefined) {
    map.delete(key)
    map.set(key, value)
  }
  return value
}

export function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  map.delete(key)
  map.set(key, value)
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function addBoundedSet<V>(set: Set<V>, value: V, maxEntries: number): void {
  set.delete(value)
  set.add(value)
  trimBoundedSet(set, maxEntries)
}

export function trimBoundedSet<V>(set: Set<V>, maxEntries: number): void {
  while (set.size > maxEntries) {
    const oldest = set.values().next().value
    if (oldest === undefined) break
    set.delete(oldest)
  }
}

export type BoundedCacheStats = {
  entries: number
  bytes: number
  maxBytes: number
}
