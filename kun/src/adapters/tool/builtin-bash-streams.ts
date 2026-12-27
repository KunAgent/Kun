import type { ChildProcess } from 'node:child_process'

/** One log combines both pipes. Pausing only the last producer would let the
 * other keep queueing writes. `exit` and `close` need not coincide: descendants
 * can inherit the pipes, but time spent paused isn't an exit flush window. */
export function captureBashStreams(
  child: ChildProcess,
  append: (chunk: Buffer) => Promise<void> | undefined,
  onError: (error: Error) => void
): () => Promise<void> {
  const pipes = [child.stdout, child.stderr].filter(pipe => pipe !== null)
  let pressure: Promise<void> | undefined
  let finished = false
  let wake: (() => void) | undefined
  const fail = (error: Error) => {
    if (!finished) onError(error)
  }
  const data = (chunk: Buffer | string) => {
    if (finished) return
    try {
      const pending = append(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      if (!pending || pressure) return
      for (const pipe of pipes) pipe.pause()
      wake?.()
      pressure = pending.catch(fail).then(() => {
        pressure = undefined
        for (const pipe of pipes) pipe.resume()
      }).catch(fail)
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)))
    }
  }
  const ended = () => wake?.()
  for (const pipe of pipes) pipe.on('error', fail).on('end', ended).on('close', ended).on('data', data)
  return async () => {
    // Spend the existing exit grace only while the pipes can actually flow.
    let remaining = 50
    while (remaining > 0) {
      if (pressure) await pressure
      if (pipes.every(pipe => pipe.readableEnded || pipe.destroyed)) break
      const start = performance.now()
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, remaining)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      wake = undefined
      remaining -= performance.now() - start
    }
    if (pressure) await pressure
    finished = true
    for (const pipe of pipes) {
      pipe.off('data', data).off('end', ended).off('close', ended)
      pipe.off('error', fail)
      pipe.on('error', ignoreLateError)
    }
  }
}

function ignoreLateError(): void {}
