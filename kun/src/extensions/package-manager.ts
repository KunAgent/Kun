import * as enablement from './package-manager-enablement.js'
import type { EnablementControl } from './enablement-control.js'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  extractKunxArchive,
  inspectDevelopmentDirectory,
  makePackageTreeReadOnly,
  verifyExtractedExtension,
  type ArchiveValidationOptions
} from './archive.js'
import { extensionError } from './errors.js'
import {
  assertManifestCompatible,
  manifestCompatibilityReport,
  manifestId
} from './manifest.js'
import { ExtensionPaths } from './paths.js'
import { ExtensionRegistry } from './registry.js'
import type {
  DevelopmentExtensionRecord,
  ExtensionManifest,
  ExtensionSource,
  InstalledExtensionVersion,
  ResolvedExtension,
  ExtensionAdmission
} from './types.js'

export type VersionSwitchContext = {
  extensionId: string
  from?: ResolvedExtension
  to: ResolvedExtension
  reason: 'install' | 'select' | 'rollback' | 'development-register' | 'development-reload'
}

export type ExtensionPackageLifecycle = {
  /**
   * Owns the durable state + selected-version transaction when supplied.
   * Implementations must invoke `commitSelection` exactly once on success.
   */
  runVersionSwitch?(
    context: VersionSwitchContext,
    commitSelection: () => Promise<void>
  ): Promise<void>
  recoverVersionSwitch?(extensionId: string): Promise<void>
  recoverVersionSwitches?(): Promise<void>
  beforeVersionSwitch?(context: VersionSwitchContext): Promise<void>
  versionSwitchFailed?(context: VersionSwitchContext, error: unknown): Promise<void>
  beforeDisable?(extensionId: string, workspaceKey?: string, workspaceRoot?: string): Promise<void>
  beforePermissionChange?(
    extensionId: string,
    workspaceKey: string,
    workspaceRoot?: string
  ): Promise<void>
  beforeUninstall?(extensionId: string): Promise<void>
}

export type ExpectedIndexedPackage = {
  extensionId: string
  version: string
  archiveSha256: string
  enginesKun: string
  apiVersion: string
  permissions: string[]
  signature?: Record<string, unknown>
}

export type InstallArchiveOptions = {
  source?: ExtensionSource
  grantedPermissions: string[]
  select?: boolean
  enable?: boolean
  expected?: ExpectedIndexedPackage
}

export class ExtensionPackageManager {
  private readonly operations = new Map<string, Promise<unknown>>()

  constructor(
    readonly paths: ExtensionPaths,
    readonly registry: ExtensionRegistry,
    private readonly validation: ArchiveValidationOptions,
    private lifecycle: ExtensionPackageLifecycle = {},
    private readonly now: () => Date = () => new Date()
  ) {}

  setLifecycle(lifecycle: ExtensionPackageLifecycle): void {
    this.lifecycle = lifecycle
  }

  async recover(extensionId?: string): Promise<void> {
    if (extensionId === undefined) {
      await this.lifecycle.recoverVersionSwitches?.()
      await this.cleanupInterruptedInstallArtifacts()
      return
    }
    await this.lifecycle.recoverVersionSwitch?.(extensionId)
  }

  compatibilityReport(manifest: ExtensionManifest): ExtensionAdmission {
    const compatibility = this.validation.compatibility
    if (compatibility === undefined) {
      throw extensionError(
        'EXTENSION_COMPATIBILITY_CONFIGURATION_MISSING',
        'Extension compatibility policy is not configured'
      )
    }
    return manifestCompatibilityReport(manifest, compatibility)
  }

  admitManifest(manifest: ExtensionManifest): ExtensionAdmission {
    const compatibility = this.validation.compatibility
    if (compatibility === undefined) {
      throw extensionError(
        'EXTENSION_COMPATIBILITY_CONFIGURATION_MISSING',
        'Extension compatibility policy is not configured'
      )
    }
    return assertManifestCompatible(manifest, compatibility)
  }

  async compatibilityReportForExtension(
    extensionId: string
  ): Promise<ExtensionAdmission | undefined> {
    await this.recover(extensionId)
    const entry = await this.registry.get(extensionId)
    if (entry === undefined) return undefined
    const manifest = entry.useDevelopment && entry.development !== undefined
      ? entry.development.manifest
      : entry.selectedVersion === undefined
        ? undefined
        : entry.versions[entry.selectedVersion]?.manifest
    return manifest === undefined ? undefined : this.compatibilityReport(manifest)
  }

  async installArchive(
    archivePath: string,
    options: InstallArchiveOptions
  ): Promise<InstalledExtensionVersion> {
    await mkdir(this.paths.stagingRoot, { recursive: true, mode: 0o700 })
    const staging = join(this.paths.stagingRoot, `install-${randomUUID()}`)
    const extractedPath = join(staging, 'package')
    let moved = false
    let destination = ''
    try {
      const extracted = await extractKunxArchive(archivePath, extractedPath, this.validation)
      validatePermissionGrant(extracted.manifest.permissions, options.grantedPermissions)
      validateExpectedPackage(extracted, options.expected)
      const extensionId = manifestId(extracted.manifest)
      await this.recover(extensionId)
      destination = this.paths.packageVersion(extensionId, extracted.manifest.version)
      const prior = await this.registry.get(extensionId)
      const existing = prior?.versions[extracted.manifest.version]
      if (await pathExists(destination)) {
        if (
          existing === undefined ||
          existing.archiveSha256 !== extracted.archiveSha256 ||
          existing.packagePath !== destination
        ) {
          throw extensionError(
            'EXTENSION_VERSION_IMMUTABLE',
            'The version directory already exists with unregistered or different content',
            { extensionId, version: extracted.manifest.version }
          )
        }
        await verifyExtractedExtension(
          destination,
          existing.manifest,
          existing.integrity,
          this.validation.limits
        )
        if (options.select ?? true) {
          await this.switchToInstalled(existing, 'install')
        }
        return existing
      }

      await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
      const record = toInstalledRecord(
        extracted,
        destination,
        options.source ?? { type: 'local', locator: resolve(archivePath) },
        options.grantedPermissions,
        this.now()
      )

      if (options.select ?? true) {
        const from = await resolveOptional(this.registry, extensionId)
        const preparedSwitch: VersionSwitchContext = {
          extensionId,
          from,
          // Migration/admission executes the new entrypoint from staging.
          // The immutable canonical directory is moved only at the registry
          // commit boundary, closing the crash window before journaling.
          to: {
            ...installedToResolved(extensionId, record),
            packagePath: extractedPath
          },
          reason: 'install'
        }
        await this.performVersionSwitch(preparedSwitch, async () => {
          await verifyExtractedExtension(
            extractedPath,
            record.manifest,
            record.integrity,
            this.validation.limits
          )
          await rename(extractedPath, destination)
          moved = true
          await makePackageTreeReadOnly(destination)
          await this.registry.registerVersion(extensionId, record, {
            select: options.select,
            enable: options.enable
          })
        })
      } else {
        await rename(extractedPath, destination)
        moved = true
        await makePackageTreeReadOnly(destination)
        await this.registry.registerVersion(extensionId, record, {
          select: false,
          enable: options.enable
        })
      }
      return record
    } catch (error) {
      if (moved && destination !== '') {
        await makeTreeWritable(destination).catch(() => undefined)
        await rm(destination, { recursive: true, force: true }).catch(() => undefined)
      }
      throw error
    } finally {
      await makeTreeWritable(staging).catch(() => undefined)
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  async selectVersion(extensionId: string, version: string): Promise<void> {
    await this.recover(extensionId)
    const entry = await this.registry.get(extensionId)
    const target = entry?.versions[version]
    if (target === undefined) {
      throw extensionError('EXTENSION_VERSION_NOT_INSTALLED', 'Extension version is not installed', {
        extensionId,
        version
      })
    }
    this.admitManifest(target.manifest)
    await verifyExtractedExtension(
      target.packagePath,
      target.manifest,
      target.integrity,
      this.validation.limits
    )
    await this.switchToInstalled(target, 'select')
  }

  async rollback(extensionId: string): Promise<void> {
    await this.recover(extensionId)
    const entry = await this.registry.get(extensionId)
    const targetVersion = entry?.previousSelectedVersion
    const target = targetVersion === undefined ? undefined : entry?.versions[targetVersion]
    if (target === undefined) {
      throw extensionError('EXTENSION_ROLLBACK_UNAVAILABLE', 'No retained previous version is available', {
        extensionId,
        targetVersion
      })
    }
    this.admitManifest(target.manifest)
    await verifyExtractedExtension(
      target.packagePath,
      target.manifest,
      target.integrity,
      this.validation.limits
    )
    const from = await resolveOptional(this.registry, extensionId)
    const context: VersionSwitchContext = {
      extensionId,
      from,
      to: installedToResolved(extensionId, target),
      reason: 'rollback'
    }
    await this.performVersionSwitch(context, async () => {
      await this.registry.rollback(extensionId)
    })
  }

  async setGlobalEnabled(extensionId: string, enabled: boolean, control?: EnablementControl): Promise<void> {
    return enablement.setGlobalEnabled(this.enablementDependencies(), extensionId, enabled, control)
  }

  async setWorkspaceEnabled(extensionId: string, workspaceKey: string, enabled: boolean | undefined, workspaceRoot?: string): Promise<void> {
    return enablement.setWorkspaceEnabled(this.enablementDependencies(), extensionId, workspaceKey, enabled, workspaceRoot)
  }

  private enablementDependencies() {
    return { registry: this.registry, recover: (id: string) => this.recover(id),
      serialize: <T>(id: string, work: () => Promise<T>) => this.serializeExtension(id, work),
      beforeDisable: this.lifecycle.beforeDisable?.bind(this.lifecycle) }
  }

  async setWorkspacePermissionGrant(
    extensionId: string,
    workspaceKey: string,
    permissions: string[] | undefined,
    expectedVersion: string,
    workspaceRoot?: string,
    enableAfterApply = false
  ): Promise<void> {
    await this.serializeExtension(extensionId, async () => {
      await this.recover(extensionId)
      const selected = await this.registry.resolve(extensionId)
      if (selected.version !== expectedVersion) {
        throw extensionError(
          'EXTENSION_VERSION_CONFLICT',
          'Extension version changed; repeat the permission review',
          {
            extensionId,
            expectedVersion,
            currentVersion: selected.version
          }
        )
      }
      await this.lifecycle.beforePermissionChange?.(extensionId, workspaceKey, workspaceRoot)
      await this.registry.setWorkspacePermissionGrant(
        extensionId,
        workspaceKey,
        permissions,
        expectedVersion,
        enableAfterApply
      )
    })
  }

  async uninstallVersion(extensionId: string, version: string): Promise<void> {
    await this.recover(extensionId)
    await this.serializeExtension(extensionId, () => this.uninstallVersionUnlocked(extensionId, version))
  }

  private async uninstallVersionUnlocked(extensionId: string, version: string): Promise<void> {
    const entry = await this.registry.get(extensionId)
    const record = entry?.versions[version]
    if (record === undefined) {
      throw extensionError('EXTENSION_VERSION_NOT_INSTALLED', 'Extension version is not installed', {
        extensionId,
        version
      })
    }
    if (entry?.selectedVersion === version || entry?.previousSelectedVersion === version) {
      await this.lifecycle.beforeUninstall?.(extensionId)
    }
    const quarantine = await quarantinePath(record.packagePath, this.paths.stagingRoot)
    try {
      await this.registry.removeVersion(extensionId, version)
    } catch (error) {
      await rename(quarantine, record.packagePath).catch(() => undefined)
      throw error
    }
    await makeTreeWritable(quarantine).catch(() => undefined)
    await rm(quarantine, { recursive: true, force: true })
  }

  async uninstall(extensionId: string): Promise<void> {
    await this.recover(extensionId)
    await this.serializeExtension(extensionId, () => this.uninstallUnlocked(extensionId))
  }

  private async uninstallUnlocked(extensionId: string): Promise<void> {
    const entry = await this.registry.get(extensionId)
    if (entry === undefined) {
      throw extensionError('EXTENSION_NOT_INSTALLED', 'Extension is not installed', { extensionId })
    }
    await this.lifecycle.beforeUninstall?.(extensionId)
    await mkdir(this.paths.stagingRoot, { recursive: true, mode: 0o700 })
    const extensionPackageRoot = join(this.paths.packageRoot, extensionId)
    const quarantine = (await pathExists(extensionPackageRoot))
      ? await quarantinePath(extensionPackageRoot, this.paths.stagingRoot)
      : undefined
    try {
      await this.registry.removeExtension(extensionId)
    } catch (error) {
      if (quarantine !== undefined) await rename(quarantine, extensionPackageRoot).catch(() => undefined)
      throw error
    }
    if (quarantine !== undefined) {
      await makeTreeWritable(quarantine).catch(() => undefined)
      await rm(quarantine, { recursive: true, force: true })
    }
  }

  async registerDevelopment(
    sourceDirectory: string,
    options: {
      grantedPermissions: string[]; enable?: boolean; select?: boolean
      providerReview?: { workspaceRoot: string; extensionId: string; expectedVersion: string }
    }
  ): Promise<DevelopmentExtensionRecord> {
    const inspection = await inspectDevelopmentDirectory(sourceDirectory, this.validation)
    this.admitManifest(inspection.manifest)
    validatePermissionGrant(inspection.manifest.permissions, options.grantedPermissions)
    const extensionId = manifestId(inspection.manifest)
    const review = options.providerReview
    if (review && (review.extensionId !== extensionId || review.expectedVersion !== inspection.manifest.version ||
        !inspection.manifest.contributes.modelProviders.length || options.select === false)) {
      throw extensionError('EXTENSION_VERSION_CONFLICT', 'Model provider changed during installation review', { extensionId })
    }
    await this.recover(extensionId)
    const timestamp = this.now().toISOString()
    const development: DevelopmentExtensionRecord = {
      path: inspection.path,
      source: { type: 'development', locator: inspection.path },
      digest: inspection.digest,
      manifest: inspection.manifest,
      requestedPermissions: [...inspection.manifest.permissions].sort(),
      grantedPermissions: [...options.grantedPermissions].sort(),
      registeredAt: timestamp,
      reloadedAt: timestamp,
      generation: 1,
      mutable: true
    }
    if (options.select ?? true) {
      const from = await resolveOptional(this.registry, extensionId)
      const context: VersionSwitchContext = {
        extensionId,
        from,
        to: developmentToResolved(extensionId, development),
        reason: 'development-register'
      }
      await this.performVersionSwitch(context, async () => {
        await this.registry.registerDevelopment(extensionId, development, {
          ...options,
          reviewedWorkspaceKey: review && this.paths.workspaceKey(review.workspaceRoot)
        })
      })
      return development
    }
    await this.serializeExtension(extensionId, async () => {
      await this.registry.registerDevelopment(extensionId, development, options)
    })
    return development
  }

  async reloadDevelopment(
    extensionId: string,
    provider?: { workspaceRoot: string; expectedVersion: string; expectedPath: string; permissions?: string[] }
  ): Promise<DevelopmentExtensionRecord> {
    await this.recover(extensionId)
    const entry = await this.registry.get(extensionId)
    const current = entry?.development
    if (current === undefined) {
      throw extensionError('EXTENSION_DEVELOPMENT_NOT_REGISTERED', 'Development source is not registered', {
        extensionId
      })
    }
    const inspection = await inspectDevelopmentDirectory(current.path, this.validation)
    this.admitManifest(inspection.manifest)
    if (manifestId(inspection.manifest) !== extensionId) {
      throw extensionError(
        'EXTENSION_DEVELOPMENT_ID_CHANGED',
        'Development extension identity cannot change during reload',
        { extensionId, current: manifestId(inspection.manifest) }
      )
    }
    if (provider && (!entry?.useDevelopment || inspection.path !== provider.expectedPath ||
        inspection.manifest.version !== provider.expectedVersion || !inspection.manifest.contributes.modelProviders.length)) {
      throw extensionError('EXTENSION_VERSION_CONFLICT', 'Model provider changed during review', { extensionId })
    }
    // Without an explicit review a provider reload may drop, but never add, permissions.
    const granted = provider ? provider.permissions ?? current.grantedPermissions.filter(
      (permission) => inspection.manifest.permissions.includes(permission)
    ) : current.grantedPermissions
    validatePermissionGrant(inspection.manifest.permissions, granted)
    const nextDevelopment: DevelopmentExtensionRecord = {
      path: inspection.path,
      source: current.source,
      digest: inspection.digest,
      manifest: inspection.manifest,
      requestedPermissions: [...inspection.manifest.permissions].sort(),
      grantedPermissions: [...granted].sort(),
      registeredAt: current.registeredAt,
      reloadedAt: this.now().toISOString(),
      generation: current.generation + 1,
      mutable: true
    }
    const context: VersionSwitchContext = {
      extensionId,
      from: await resolveOptional(this.registry, extensionId),
      to: developmentToResolved(extensionId, nextDevelopment),
      reason: 'development-reload'
    }
    let updated
    if (entry?.useDevelopment) {
      await this.performVersionSwitch(context, async () => {
        updated = await this.registry.reloadDevelopment(extensionId, nextDevelopment, provider && {
          workspaceKey: this.paths.workspaceKey(provider.workspaceRoot),
          reviewed: provider.permissions !== undefined,
          previousDigest: current.digest
        })
      })
    } else {
      await this.serializeExtension(extensionId, async () => {
        updated = await this.registry.reloadDevelopment(extensionId, nextDevelopment)
      })
    }
    return updated!.development!
  }

  async resolveForActivation(extensionId: string, workspaceKey?: string): Promise<ResolvedExtension> {
    const { resolvedScopes } = await this.resolveActivation(
      extensionId,
      workspaceKey === undefined ? [] : [workspaceKey],
      () => undefined
    )
    return resolvedScopes[0]!
  }

  /** Recover, capture the lifecycle fence, and resolve every scope within one package lane. */
  async resolveActivation<T>(
    extensionId: string,
    workspaceKeys: readonly string[],
    captureFence: () => T
  ): Promise<{ resolvedScopes: ResolvedExtension[]; fence: T }> {
    return this.serializeExtension(extensionId, async () => {
      await this.recover(extensionId)
      const fence = captureFence()
      const keys: readonly (string | undefined)[] = workspaceKeys.length > 0
        ? workspaceKeys
        : [undefined]
      const resolvedScopes: ResolvedExtension[] = []
      for (const workspaceKey of keys) {
        resolvedScopes.push(await this.resolveForActivationSerialized(extensionId, workspaceKey))
      }
      return { resolvedScopes, fence }
    })
  }

  /** Wait for the package or permission transaction currently fencing this extension. */
  async waitForPendingOperation(extensionId: string): Promise<void> {
    // A new transaction can be queued while the promise observed here is
    // settling. Keep following the serialized tail until it is stable so an
    // activation cannot slip between two adjacent lifecycle changes.
    while (true) {
      const pending = this.operations.get(extensionId)
      if (pending === undefined) return
      await pending
      if (this.operations.get(extensionId) === pending) return
    }
  }

  private async resolveForActivationSerialized(
    extensionId: string,
    workspaceKey?: string
  ): Promise<ResolvedExtension> {
    if (workspaceKey !== undefined && !(await this.registry.isWorkspaceTrusted(extensionId, workspaceKey))) {
      throw extensionError(
        'EXTENSION_WORKSPACE_UNTRUSTED',
        'Extension activation requires an explicitly trusted workspace',
        { extensionId, workspaceKey }
      )
    }
    if (!(await this.registry.isEnabled(extensionId, workspaceKey))) {
      throw extensionError('EXTENSION_DISABLED', 'Extension is disabled in this scope', {
        extensionId,
        workspaceKey
      })
    }
    const resolved = await this.registry.resolve(extensionId, workspaceKey)
    if (resolved.development) {
      const current = await inspectDevelopmentDirectory(resolved.packagePath, this.validation)
      const entry = await this.registry.get(extensionId)
      if (entry?.development?.digest !== current.digest) {
        throw extensionError(
          'EXTENSION_DEVELOPMENT_RELOAD_REQUIRED',
          'Development source changed; explicit reload is required',
          { extensionId, generation: resolved.generation }
        )
      }
    } else {
      const entry = await this.registry.get(extensionId)
      const record = entry?.versions[resolved.version]
      if (record === undefined) {
        throw extensionError('EXTENSION_VERSION_UNAVAILABLE', 'Selected extension version is unavailable', {
          extensionId,
          version: resolved.version
        })
      }
      await verifyExtractedExtension(
        record.packagePath,
        record.manifest,
        record.integrity,
        this.validation.limits
      )
    }
    this.admitManifest(resolved.manifest)
    return resolved
  }

  private async switchToInstalled(
    target: InstalledExtensionVersion,
    reason: 'install' | 'select'
  ): Promise<void> {
    this.admitManifest(target.manifest)
    const extensionId = manifestId(target.manifest)
    const from = await resolveOptional(this.registry, extensionId)
    const context: VersionSwitchContext = {
      extensionId,
      from,
      to: installedToResolved(extensionId, target),
      reason
    }
    await this.performVersionSwitch(context, async () => {
      await this.registry.selectVersion(extensionId, target.version)
    })
  }

  private async performVersionSwitch(
    context: VersionSwitchContext,
    commitSelection: () => Promise<void>
  ): Promise<void> {
    await this.serializeExtension(context.extensionId, async () => {
      if (this.lifecycle.runVersionSwitch !== undefined) {
        await this.lifecycle.runVersionSwitch(context, commitSelection)
        return
      }
      await this.lifecycle.beforeVersionSwitch?.(context)
      try {
        await commitSelection()
      } catch (error) {
        await rethrowAfterSwitchRollback(this.lifecycle, context, error)
      }
    })
  }

  private serializeExtension<T>(
    extensionId: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const prior = this.operations.get(extensionId) ?? Promise.resolve()
    const result = prior.then(operation, operation)
    this.operations.set(extensionId, result.then(
      () => undefined,
      () => undefined
    ))
    return result
  }

  private async cleanupInterruptedInstallArtifacts(): Promise<void> {
    const stagingEntries = await readdir(this.paths.stagingRoot, { withFileTypes: true })
      .catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return []
        throw error
    })
    for (const entry of stagingEntries) {
      if (!entry.name.startsWith('install-') && !entry.name.startsWith('recovery-')) continue
      const path = join(this.paths.stagingRoot, entry.name)
      if (!entry.isSymbolicLink()) await makeTreeWritable(path).catch(() => undefined)
      await rm(path, { recursive: !entry.isSymbolicLink(), force: true })
    }

    const registry = await this.registry.read()
    const packageEntries = await readdir(this.paths.packageRoot, { withFileTypes: true })
      .catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return []
        throw error
      })
    for (const extensionEntry of packageEntries) {
      if (!extensionEntry.isDirectory() || !isExtensionId(extensionEntry.name)) continue
      const extensionId = extensionEntry.name
      const registeredPaths = new Set(
        Object.values(registry.extensions[extensionId]?.versions ?? {})
          .map((version) => version.packagePath)
      )
      const extensionRoot = join(this.paths.packageRoot, extensionId)
      const versionEntries = await readdir(extensionRoot, { withFileTypes: true })
      for (const versionEntry of versionEntries) {
        const candidate = join(extensionRoot, versionEntry.name)
        if (registeredPaths.has(candidate)) continue
        if (versionEntry.isSymbolicLink()) {
          await rm(candidate, { force: true })
          continue
        }
        if (!versionEntry.isDirectory()) continue
        await makeTreeWritable(candidate)
        await rm(candidate, { recursive: true, force: true })
      }
    }
  }
}

import {
  toInstalledRecord,
  validatePermissionGrant,
  validateExpectedPackage,
  resolveOptional,
  quarantinePath,
  makeTreeWritable,
  isExtensionId,
  pathExists,
  installedToResolved,
  developmentToResolved,
  rethrowAfterSwitchRollback
} from './package-manager-support.js'
