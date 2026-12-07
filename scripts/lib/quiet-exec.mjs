import { spawnSync } from 'node:child_process'

const probeCache = new Map()

function defaultProbe(command, args) {
  const result = spawnSync(command, args, { stdio: 'ignore' })
  return !result.error && result.status === 0
}

function candidatesFor(mode, platform) {
  if (mode === 'normal') return []
  if (platform === 'darwin') {
    if (mode === 'background') {
      return [
        {
          prefixCommand: '/usr/sbin/taskpolicy',
          prefixArgs: ['-b'],
          probeArgs: ['-b', '/usr/bin/true'],
          label: 'macOS background (E-cores + IO throttle)'
        },
        {
          prefixCommand: '/usr/sbin/taskpolicy',
          prefixArgs: ['-d', 'throttle', '-c', 'background'],
          probeArgs: ['-d', 'throttle', '-c', 'background', '/usr/bin/true'],
          label: 'macOS background QoS + IO throttle'
        },
        {
          prefixCommand: '/usr/sbin/taskpolicy',
          prefixArgs: ['-c', 'background'],
          probeArgs: ['-c', 'background', '/usr/bin/true'],
          label: 'macOS background QoS'
        }
      ]
    }
    return [
      {
        prefixCommand: '/usr/sbin/taskpolicy',
        prefixArgs: ['-d', 'throttle', '-c', 'utility'],
        probeArgs: ['-d', 'throttle', '-c', 'utility', '/usr/bin/true'],
        label: 'macOS utility QoS + IO throttle'
      },
      {
        prefixCommand: '/usr/sbin/taskpolicy',
        prefixArgs: ['-c', 'utility'],
        probeArgs: ['-c', 'utility', '/usr/bin/true'],
        label: 'macOS utility QoS'
      }
    ]
  }
  if (platform === 'linux') {
    return [
      {
        prefixCommand: 'ionice',
        prefixArgs: ['-c', '3', 'nice', '-n', '15'],
        probeArgs: ['-c', '3', 'nice', '-n', '15', 'true'],
        label: 'Linux idle IO + nice 15'
      },
      {
        prefixCommand: 'nice',
        prefixArgs: ['-n', '15'],
        probeArgs: ['-n', '15', 'true'],
        label: 'Linux nice 15'
      }
    ]
  }
  return []
}

export function resolveQuietWrapper(mode = 'utility', options = {}) {
  const platform = options.platform ?? process.platform
  const probe = options.probe ?? defaultProbe
  const useMemo = options.probe === undefined && options.platform === undefined
  const cacheKey = `${platform}:${mode}`
  if (useMemo && probeCache.has(cacheKey)) return probeCache.get(cacheKey)

  let chosen = {
    prefixCommand: null,
    prefixArgs: [],
    label: mode === 'normal' ? 'normal' : 'direct (no OS QoS wrapper available)'
  }
  for (const candidate of candidatesFor(mode, platform)) {
    if (probe(candidate.prefixCommand, candidate.probeArgs)) {
      chosen = {
        prefixCommand: candidate.prefixCommand,
        prefixArgs: candidate.prefixArgs,
        label: candidate.label
      }
      break
    }
  }
  if (useMemo) probeCache.set(cacheKey, chosen)
  return chosen
}

export function buildQuietEnv(baseEnv = process.env, options = {}) {
  const env = { ...baseEnv }
  const { workers, maxOldSpaceMb } = options

  if (workers !== undefined && workers !== null) {
    env.VITEST_MAX_WORKERS = String(workers)
  }
  if (
    Number.isFinite(maxOldSpaceMb) &&
    maxOldSpaceMb > 0 &&
    !/(?:^|\s)--max-old-space-size(?:=|\s)/.test(env.NODE_OPTIONS ?? '')
  ) {
    const flag = `--max-old-space-size=${Math.floor(maxOldSpaceMb)}`
    env.NODE_OPTIONS = env.NODE_OPTIONS ? `${env.NODE_OPTIONS} ${flag}` : flag
  }
  return env
}

export function buildQuietSpawnSpec(command, args = [], options = {}) {
  const mode = options.mode ?? 'utility'
  const wrapper = resolveQuietWrapper(mode, {
    platform: options.platform,
    probe: options.probe
  })
  const env = buildQuietEnv(options.env ?? process.env, {
    workers: options.workers,
    maxOldSpaceMb: options.maxOldSpaceMb
  })

  if (!wrapper.prefixCommand) {
    return { command, args: [...args], env, qosLabel: wrapper.label }
  }
  return {
    command: wrapper.prefixCommand,
    args: [...wrapper.prefixArgs, command, ...args],
    env,
    qosLabel: wrapper.label
  }
}

export function npmCommand(platform = process.platform) {
  return platform === 'win32' ? 'npm.cmd' : 'npm'
}

export function runQuietCommand(command, args = [], options = {}) {
  const spec = buildQuietSpawnSpec(command, args, options)
  const result = spawnSync(spec.command, spec.args, {
    cwd: options.cwd ?? process.cwd(),
    env: spec.env,
    stdio: options.stdio ?? 'inherit'
  })
  return {
    status: result.status,
    signal: result.signal,
    error: result.error,
    qosLabel: spec.qosLabel
  }
}
