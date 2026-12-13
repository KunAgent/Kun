import { spawn } from 'node:child_process'

export const ended = 'SIMULATOR_SESSION_ENDED'
export const requireCurrent = (current: () => boolean) => { if (!current()) throw new Error(ended) }
export type CommandOptions = { cwd: string; env: NodeJS.ProcessEnv; timeout: number }
export type CommandResult = { ok: boolean; text: string; stdout?: string; truncated?: boolean; stdoutTruncated?: boolean; reason?: 'timeout' | 'unavailable' }
export type ProjectCommand = (binary: string, args: string[], current: () => boolean, options: CommandOptions) => Promise<CommandResult>
const outputLimit = 256 * 1024

export const runProjectCommand: ProjectCommand = async (binary, args, current, { cwd, env, timeout }) => {
  requireCurrent(current)
  const child = spawn(binary, args, { cwd, env, detached: true, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  return new Promise(resolve => {
    let closed = false, settled = false, stopping = false, truncated = false
    let reason: CommandResult['reason']
    let tail: Buffer<ArrayBufferLike> = Buffer.alloc(0), stdout: Buffer<ArrayBufferLike> = Buffer.alloc(0)
    let stdoutTruncated = false
    let timer: ReturnType<typeof setTimeout>, watch: ReturnType<typeof setInterval>, force: ReturnType<typeof setTimeout> | undefined
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer); clearTimeout(force); clearInterval(watch)
      resolve({ ok, text: tail.toString('utf8'), stdout: stdout.toString('utf8'), truncated, stdoutTruncated, reason })
    }
    const signal = (name: NodeJS.Signals) => {
      if (!child.pid) return
      try { process.kill(-child.pid, name) } catch { /* Owned group already exited. */ }
    }
    const stop = () => {
      if (stopping || closed) return
      stopping = true
      signal('SIGTERM')
      force = setTimeout(() => {
        signal('SIGKILL')
        child.stdout.destroy(); child.stderr.destroy()
        finish(false)
      }, 750)
    }
    const append = (previous: Buffer, bytes: Buffer) => bytes.length >= outputLimit ? Buffer.from(bytes.subarray(-outputLimit))
      : Buffer.concat([previous.subarray(Math.max(0, previous.length + bytes.length - outputLimit)), bytes])
    const diagnostic = (bytes: Buffer) => {
      if (bytes.length + tail.length > outputLimit) truncated = true
      tail = append(tail, bytes)
    }
    child.stdout.on('data', (bytes: Buffer) => {
      if (bytes.length + stdout.length > outputLimit) stdoutTruncated = true
      stdout = append(stdout, bytes)
      diagnostic(bytes)
    })
    child.stderr.on('data', diagnostic)
    child.once('error', () => { reason = 'unavailable' })
    child.once('close', code => {
      closed = true
      if (!stopping) finish(code === 0 && !reason)
    })
    timer = setTimeout(() => { reason = 'timeout'; stop() }, timeout)
    watch = setInterval(() => { if (!current()) stop() }, 50)
  })
}

// Return only allowlisted categories and advice; raw diagnostics can contain URLs,
// credentials, absolute paths, source lines, or data from another app.
const diagnoses: [RegExp, string, string][] = [
  [/provisioning profile|code sign(?:ing)?|requires a development team|errSecInternalComponent/i, '代码签名或描述文件', '检查 Xcode 的 Team、签名与设备描述文件。'],
  [/no space left|disk full|insufficient.storage/i, '存储空间不足', '检查主机和目标设备的可用空间。'],
  [/sdk location not found|failed to find target|ANDROID_(?:HOME|SDK_ROOT)|unable to find a destination|xcode-select/i, 'SDK 或构建目标不可用', '检查 SDK、Xcode 和目标系统版本。'],
  [/could not resolve|failed to resolve|could not find method|package resolution|unable to find a specification|module not found|no such module/i, '依赖或模块解析失败', '检查项目已安装的依赖和构建配置。'],
  [/INSTALL_FAILED_UPDATE_INCOMPATIBLE|INSTALL_PARSE_FAILED_NO_CERTIFICATES/i, '安装签名不兼容', '检查构建签名，未自动卸载或修改现有应用。'],
  [/INSTALL_FAILED_VERSION_DOWNGRADE/i, '无法降级安装', '构建不低于设备上已安装版本的应用。'],
  [/INSTALL_FAILED_(?:NO_MATCHING_ABIS|OLDER_SDK)/i, '安装包与设备不兼容', '检查 ABI 和最低系统版本。'],
  [/unable to load script|could not connect to development server|metro.*(?:not running|connect)/i, 'JavaScript 开发服务器不可用', '检查项目自己的 Metro 或预打包配置。'],
  [/fatal exception|fatal signal|uncaught exception|SIGABRT|EXC_BAD_ACCESS|fatal error/i, '运行时崩溃', '在本地 IDE 中查看应用进程的完整堆栈。'],
  [/permission denied|securityexception|not authorized|not permitted/i, '权限或授权失败', '检查项目权限、设备解锁状态和本机授权。'],
  [/compilation failed|compile error|syntax error|error:|\bFAILURE\b/i, '构建或运行报错', '在本地 IDE 中查看完整诊断。']
]

export function summarizeDiagnostics(text: string) {
  return diagnoses.filter(([pattern]) => pattern.test(text)).slice(0, 4).map(([, category, advice]) => `${category}：${advice}`).join('\n')
}

export function failedStage(stage: string, result: CommandResult) {
  if (result.reason === 'timeout') return `${stage}超时，已停止本地命令；设备侧已开始的步骤可能已经完成。`
  if (result.reason === 'unavailable') return `${stage}所需的本地工具无法启动。`
  const summary = summarizeDiagnostics(result.text)
  return `${stage}失败。${summary ? `\n${summary}` : '请在本地 IDE 或终端检查该阶段，原始工具输出未回传。'}`
}
