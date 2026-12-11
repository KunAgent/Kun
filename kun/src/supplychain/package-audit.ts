import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto'

export type PackageSource = 'skill' | 'mcp' | 'remote-mcp'

export type PackageManifest = {
  name: string
  version: string
  publisher?: string
  packageName?: string
  permissions?: string[]
  contentHash?: string
  signed?: boolean
  signatureBase64?: string
}

export type AuditFinding = {
  severity: 'info' | 'warn' | 'block'
  code: string
  message: string
}

export type PackageAuditResult = {
  name: string
  version: string
  source: PackageSource
  policy: 'advisory' | 'strict'
  installable: boolean
  findings: AuditFinding[]
  sensitivePermissions: string[]
  hashVerified?: boolean
  signatureVerified?: boolean
}

export type UpdateDecision = {
  allowed: boolean
  requiresConsent: boolean
  reason: string
}

const SENSITIVE_PERMISSIONS = new Set([
  'command',
  'exec',
  'shell',
  'secret',
  'secrets',
  'env',
  'network',
  'file',
  'filesystem-write',
  'process'
])

export function computeContentHash(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

export function verifyContentHash(content: string | Buffer, expectedHash: string): boolean {
  const actual = computeContentHash(content).toLowerCase()
  const expected = expectedHash.trim().toLowerCase().replace(/^sha256:/, '')
  if (actual.length !== expected.length) return false
  let diff = 0
  for (let index = 0; index < actual.length; index += 1) {
    diff |= actual.charCodeAt(index) ^ expected.charCodeAt(index)
  }
  return diff === 0
}

export function verifyPackageSignature(input: {
  content: string | Buffer
  signatureBase64: string
  publisherPublicKeyPem: string
}): boolean {
  try {
    const key = createPublicKey(input.publisherPublicKeyPem)
    const signature = Buffer.from(input.signatureBase64, 'base64')
    if (signature.length === 0) return false
    const data = Buffer.isBuffer(input.content) ? input.content : Buffer.from(input.content, 'utf8')
    const algorithm = key.asymmetricKeyType === 'ed25519' || key.asymmetricKeyType === 'ed448'
      ? null
      : 'sha256'
    return cryptoVerify(algorithm, data, key, signature)
  } catch {
    return false
  }
}

export function auditPackage(input: {
  source: PackageSource
  manifest: PackageManifest
  content?: string | Buffer
  trustedPublisherKeys?: Record<string, string>
  strict?: boolean
  sensitivePermissionConsent?: boolean
}): PackageAuditResult {
  const findings: AuditFinding[] = []
  const { manifest } = input
  const policy = input.strict === false ? 'advisory' : 'strict'
  const strict = policy === 'strict'
  const policySeverity = (severity: AuditFinding['severity']): AuditFinding['severity'] =>
    strict && severity === 'warn' ? 'block' : severity

  if (!isExactVersion(manifest.version)) {
    findings.push({
      severity: policySeverity('warn'),
      code: 'unpinned_version',
      message: `version "${manifest.version}" is not exactly pinned`
    })
  }
  if (!manifest.publisher) {
    findings.push({
      severity: policySeverity('warn'),
      code: 'unknown_publisher',
      message: 'package has no declared publisher'
    })
  }

  let hashVerified: boolean | undefined
  if (input.content === undefined) {
    hashVerified = false
    findings.push({
      severity: strict ? 'block' : 'warn',
      code: 'content_missing',
      message: 'downloaded package bytes were not provided, so integrity cannot be verified'
    })
  } else if (!manifest.contentHash) {
    hashVerified = false
    findings.push({
      severity: policySeverity('warn'),
      code: 'no_content_hash',
      message: 'no declared content hash to verify downloaded bytes'
    })
  } else if (verifyContentHash(input.content, manifest.contentHash)) {
    hashVerified = true
    findings.push({
      severity: 'info',
      code: 'hash_verified',
      message: 'downloaded bytes match the declared SHA-256 hash'
    })
  } else {
    hashVerified = false
    findings.push({
      severity: 'block',
      code: 'hash_mismatch',
      message: 'downloaded bytes do not match the declared content hash'
    })
  }

  let signatureVerified: boolean | undefined
  if (manifest.signatureBase64 && input.content !== undefined) {
    const publisherKey = manifest.publisher ? input.trustedPublisherKeys?.[manifest.publisher] : undefined
    if (!publisherKey) {
      findings.push({
        severity: policySeverity('warn'),
        code: 'unknown_signer',
        message: 'package is signed, but the publisher is not in the runtime trust store'
      })
    } else if (verifyPackageSignature({
      content: input.content,
      signatureBase64: manifest.signatureBase64,
      publisherPublicKeyPem: publisherKey
    })) {
      signatureVerified = true
      findings.push({
        severity: 'info',
        code: 'signature_verified',
        message: `signature verified against trusted publisher "${manifest.publisher}"`
      })
    } else {
      signatureVerified = false
      findings.push({
        severity: 'block',
        code: 'signature_invalid',
        message: 'package signature does not verify against the trusted publisher key'
      })
    }
  } else if (manifest.signed || manifest.signatureBase64) {
    findings.push({
      severity: strict ? 'block' : 'warn',
      code: 'signature_unverified',
      message: 'package declares a signature, but it could not be verified from the provided bytes'
    })
  } else {
    findings.push({
      severity: strict ? 'block' : 'warn',
      code: 'unsigned',
      message: 'package is not signed'
    })
  }

  const sensitivePermissions = [
    ...new Set(
      (manifest.permissions ?? [])
        .map(normalizePermission)
        .filter((permission) => SENSITIVE_PERMISSIONS.has(permission))
    )
  ]
  if (sensitivePermissions.length > 0) {
    findings.push({
      severity: strict && !input.sensitivePermissionConsent ? 'block' : 'warn',
      code: 'sensitive_permissions',
      message: `requests sensitive permission(s): ${sensitivePermissions.join(', ')}`
    })
  }

  return {
    name: manifest.name,
    version: manifest.version,
    source: input.source,
    policy,
    installable: !findings.some((finding) => finding.severity === 'block'),
    findings,
    sensitivePermissions,
    ...(hashVerified !== undefined ? { hashVerified } : {}),
    ...(signatureVerified !== undefined ? { signatureVerified } : {})
  }
}

export function evaluateUpdate(input: {
  current: PackageManifest
  next: PackageManifest
  locked?: boolean
  autoUpdate?: boolean
}): UpdateDecision {
  if (input.locked) {
    return { allowed: false, requiresConsent: true, reason: 'package version is locked' }
  }
  if (input.current.name.trim() !== input.next.name.trim()) {
    return {
      allowed: false,
      requiresConsent: true,
      reason: `package name changed ${input.current.name} -> ${input.next.name}`
    }
  }
  const currentPackageName = normalizedOptionalString(input.current.packageName)
  const nextPackageName = normalizedOptionalString(input.next.packageName)
  if (currentPackageName !== nextPackageName) {
    return {
      allowed: false,
      requiresConsent: true,
      reason: `packageName changed ${currentPackageName ?? '(none)'} -> ${nextPackageName ?? '(none)'}`
    }
  }
  const currentPublisher = normalizedOptionalString(input.current.publisher)
  const nextPublisher = normalizedOptionalString(input.next.publisher)
  if (currentPublisher !== nextPublisher) {
    return {
      allowed: false,
      requiresConsent: true,
      reason: `publisher changed ${currentPublisher ?? '(none)'} -> ${nextPublisher ?? '(none)'}`
    }
  }
  const currentSignature = normalizedOptionalString(input.current.signatureBase64)
  const nextSignature = normalizedOptionalString(input.next.signatureBase64)
  if (
    (input.current.signed === true && input.next.signed === false) ||
    (input.current.signed === true && input.next.signed !== true && !nextSignature)
  ) {
    return {
      allowed: false,
      requiresConsent: true,
      reason: 'package signature status was downgraded'
    }
  }
  if (currentSignature && !nextSignature) {
    return {
      allowed: false,
      requiresConsent: true,
      reason: 'package signature was stripped'
    }
  }
  const currentHash = normalizedOptionalString(input.current.contentHash)
  const nextHash = normalizedOptionalString(input.next.contentHash)
  if (currentHash && !nextHash) {
    return {
      allowed: false,
      requiresConsent: true,
      reason: 'package contentHash was stripped'
    }
  }
  const currentVersion = parseSemVer(input.current.version)
  const nextVersion = parseSemVer(input.next.version)
  if (currentVersion === null || nextVersion === null) {
    return { allowed: false, requiresConsent: true, reason: 'update version is not exactly pinned' }
  }
  if (compareSemVer(nextVersion, currentVersion) < 0) {
    return {
      allowed: false,
      requiresConsent: true,
      reason: `version downgrade ${input.current.version} -> ${input.next.version} is not allowed`
    }
  }
  if (nextVersion.major > currentVersion.major) {
    return {
      allowed: false,
      requiresConsent: true,
      reason: `major version change ${input.current.version} -> ${input.next.version}`
    }
  }
  if (currentVersion.major === 0n && nextVersion.minor > currentVersion.minor) {
    return {
      allowed: false,
      requiresConsent: true,
      reason: `0.x minor version change ${input.current.version} -> ${input.next.version}`
    }
  }
  const previousPermissions = new Set((input.current.permissions ?? []).map(normalizePermission))
  const newSensitivePermissions = [
    ...new Set(
      (input.next.permissions ?? [])
        .map(normalizePermission)
        .filter((permission) => SENSITIVE_PERMISSIONS.has(permission) && !previousPermissions.has(permission))
    )
  ]
  if (newSensitivePermissions.length > 0) {
    return {
      allowed: false,
      requiresConsent: true,
      reason: `new sensitive permission(s): ${newSensitivePermissions.join(', ')}`
    }
  }
  if (!input.autoUpdate) {
    return { allowed: false, requiresConsent: true, reason: 'auto-update is disabled' }
  }
  return { allowed: true, requiresConsent: false, reason: 'minor/patch update within policy' }
}

type ParsedSemVer = {
  major: bigint
  minor: bigint
  patch: bigint
  prerelease: string[]
}

function normalizePermission(value: string): string {
  return value.trim().toLowerCase()
}

function normalizedOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function parseSemVer(version: string): ParsedSemVer | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(version.trim())
  if (!match) return null
  const prereleaseRaw = match[4]
  const prerelease = prereleaseRaw ? prereleaseRaw.split('.') : []
  if (prerelease.some((identifier) => identifier.length === 0)) return null
  const buildRaw = match[5]
  if (buildRaw && buildRaw.split('.').some((identifier) => identifier.length === 0)) return null
  return {
    major: BigInt(match[1]!),
    minor: BigInt(match[2]!),
    patch: BigInt(match[3]!),
    prerelease
  }
}

function compareSemVer(left: ParsedSemVer, right: ParsedSemVer): number {
  if (left.major !== right.major) return left.major < right.major ? -1 : 1
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1
  const leftPre = left.prerelease
  const rightPre = right.prerelease
  if (leftPre.length === 0 && rightPre.length === 0) return 0
  if (leftPre.length === 0) return 1
  if (rightPre.length === 0) return -1
  const len = Math.min(leftPre.length, rightPre.length)
  for (let index = 0; index < len; index += 1) {
    const a = leftPre[index]!
    const b = rightPre[index]!
    if (a === b) continue
    const aNum = /^\d+$/.test(a)
    const bNum = /^\d+$/.test(b)
    if (aNum && bNum) {
      const aBig = BigInt(a)
      const bBig = BigInt(b)
      if (aBig !== bBig) return aBig < bBig ? -1 : 1
      continue
    }
    if (aNum !== bNum) return aNum ? -1 : 1
    return a < b ? -1 : 1
  }
  if (leftPre.length === rightPre.length) return 0
  return leftPre.length < rightPre.length ? -1 : 1
}

function isExactVersion(version: string): boolean {
  return parseSemVer(version) !== null
}
