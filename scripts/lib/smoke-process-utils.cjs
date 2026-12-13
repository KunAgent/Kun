'use strict'

const { createConnection, createServer } = require('node:net')

function delay(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds))
}

function releaseChildProcessHandles(child) {
  child?.stdout?.destroy()
  child?.stderr?.destroy()
  child?.unref?.()
}

async function withTimeout(operation, timeoutMs, description) {
  let timeout
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`Timed out while ${description}`)), timeoutMs)
      })
    ])
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

async function availablePort(label = 'smoke') {
  const server = createServer()
  await new Promise((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolvePromise)
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  await new Promise((resolvePromise, reject) => {
    server.close((error) => error ? reject(error) : resolvePromise())
  })
  if (!port) throw new Error(`Could not allocate a ${label} port`)
  return port
}

function isPortOpen(port, timeoutMs = 250) {
  return new Promise((resolvePromise) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    let settled = false
    const finish = (open) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolvePromise(open)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.unref()
  })
}

function hasProcessExited(child) {
  if (!child) return false
  if (typeof child === 'function') return Boolean(child()?.exited)
  const hasExitCode = child.exitCode !== null && child.exitCode !== undefined
  const hasSignalCode = child.signalCode !== null && child.signalCode !== undefined
  return hasExitCode || hasSignalCode
}

async function waitForPortOpen(port, timeoutMs, child, label = 'Renderer', probe = isPortOpen) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (hasProcessExited(child)) {
      throw new Error(`${label} exited before port ${port} opened`)
    }
    if (await probe(port)) return
    await delay(100)
  }
  throw new Error(`Timed out waiting for ${label.toLowerCase()} port ${port}`)
}

async function poll(check, timeoutMs, description, options = {}) {
  const { intervalMs = 200, checkTerminalFailure } =
    typeof options === 'function' ? { checkTerminalFailure: options } : options
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    if (checkTerminalFailure) checkTerminalFailure()
    try {
      const value = await check()
      if (checkTerminalFailure) checkTerminalFailure()
      if (value) return value
      lastError = undefined
    } catch (error) {
      if (checkTerminalFailure) checkTerminalFailure()
      lastError = error
    }
    await delay(intervalMs)
  }
  if (checkTerminalFailure) checkTerminalFailure()
  const suffix = lastError ? `: ${lastError instanceof Error ? lastError.message : String(lastError)}` : ''
  throw new Error(`Timed out waiting for ${description}${suffix}`)
}

function argumentValue(name, argv = process.argv) {
  const index = argv.indexOf(name)
  if (index < 0) return undefined
  const value = argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`)
  return value
}

function positiveIntegerArgument(name, fallback, argv = process.argv) {
  const raw = argumentValue(name, argv)
  if (raw === undefined) return fallback
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`)
  }
  return parsed
}

module.exports = {
  argumentValue,
  availablePort,
  delay,
  isPortOpen,
  poll,
  positiveIntegerArgument,
  releaseChildProcessHandles,
  waitForPortOpen,
  withTimeout
}
