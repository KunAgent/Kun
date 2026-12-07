import { AsyncLocalStorage } from 'node:async_hooks'

const physicalManagerScope = new AsyncLocalStorage<boolean>()

/**
 * Marks execution running on behalf of the physical Service Manager data owner
 * so co-hosted Runtime code can share the same OS process while Manager disk
 * I/O and locks never route back through HTTP to itself.
 */
export function runInPhysicalManagerScope<T>(fn: () => T): T {
  return physicalManagerScope.run(true, fn)
}

export function isInPhysicalManagerScope(): boolean {
  return physicalManagerScope.getStore() === true
}
