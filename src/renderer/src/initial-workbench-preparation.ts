export type InitialWorkbenchPreparationSnapshot = {
  route: string
  initialSetupOpen: boolean
}

export type InitialWorkbenchPreparationDeps = {
  boot: () => Promise<void>
  getSnapshot: () => InitialWorkbenchPreparationSnapshot
  loadWorkbench: () => Promise<unknown>
  loadSettingsView: () => Promise<unknown>
  loadInitialSetupDialog: () => Promise<unknown>
}

const MAX_STABILITY_ATTEMPTS = 3

function sameSnapshot(
  before: InitialWorkbenchPreparationSnapshot,
  after: InitialWorkbenchPreparationSnapshot
): boolean {
  return before.route === after.route && before.initialSetupOpen === after.initialSetupOpen
}

async function preloadSnapshot(
  deps: InitialWorkbenchPreparationDeps,
  snapshot: InitialWorkbenchPreparationSnapshot
): Promise<void> {
  await Promise.all([
    snapshot.route === 'settings' ? deps.loadSettingsView() : deps.loadWorkbench(),
    snapshot.initialSetupOpen ? deps.loadInitialSetupDialog() : Promise.resolve()
  ])
}

export function createInitialWorkbenchPreparer(
  deps: InitialWorkbenchPreparationDeps
): () => Promise<void> {
  let activePreparation: Promise<void> | null = null
  return () => {
    if (activePreparation) return activePreparation
    const preparation = (async () => {
      // Route-chunk loading and store boot are independent, so the first
      // preload starts alongside boot() instead of queueing behind it. A
      // rejection is captured here and rethrown after boot settles so a failed
      // chunk never surfaces as an unhandled rejection.
      const firstSnapshot = deps.getSnapshot()
      const preloaded = preloadSnapshot(deps, firstSnapshot).then(
        () => null,
        (error: unknown) => error
      )
      await deps.boot()
      const preloadError = await preloaded
      if (preloadError !== null) throw preloadError
      // boot() may have changed the route; re-preload the settled snapshot
      // within the remaining stability budget.
      let snapshot = firstSnapshot
      for (let attempt = 1; attempt < MAX_STABILITY_ATTEMPTS; attempt += 1) {
        const current = deps.getSnapshot()
        if (sameSnapshot(snapshot, current)) return
        snapshot = current
        await preloadSnapshot(deps, current)
      }
    })()
    activePreparation = preparation
    void preparation.catch(() => {
      if (activePreparation === preparation) activePreparation = null
    })
    return preparation
  }
}
