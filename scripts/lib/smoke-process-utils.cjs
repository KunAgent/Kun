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

async function waitForPortOpen(port, timeoutMs, child, label = 'Renderer') {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      throw new Error(`${label} exited before port ${port} opened`)
    }
    if (await isPortOpen(port)) return
    await delay(100)
  }
  throw new Error(`Timed out waiting for ${label.toLowerCase()} port ${port}`)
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
  positiveIntegerArgument,
  releaseChildProcessHandles,
  waitForPortOpen,
  withTimeout
}
