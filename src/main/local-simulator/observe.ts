import type { LocalSimulatorFrame, MobileNode } from '../../shared/local-simulator'
import type { MobileTarget } from './backend'
import { localAxe } from './ios-simctl'
import { check, record, startIosCommand } from './ios-tools'
import { wdaRequest } from './ios-wda'
import { adbLayout } from './observe-adb'
import { observeOcr } from './observe-ocr'
import { androidTree, iosTree, matchesFrame, maxReply, validSize } from './observe-tree'

const unavailable = () => new Error('SIMULATOR_OBSERVATION_UNAVAILABLE')

async function tree(target: MobileTarget, frame: LocalSimulatorFrame, current: () => boolean) {
  if (target.platform === 'android') return androidTree(await adbLayout(target.transport, current), frame)
  if (target.platform !== 'ios') return
  if (target.physical) {
    if (!target.wdaUrl) return
    // Use the existing USB lease, not the device ID or a renderer-supplied endpoint.
    const get = wdaRequest(target.wdaUrl)
    const screen = await get('/wda/screen', current)
    const { width, height } = record(record(screen.value).screenSize)
    const size = typeof width === 'number' && typeof height === 'number' ? { width, height } : undefined
    if (size && !matchesFrame(size, frame)) return
    const source = await get('/source', current)
    return iosTree(source.value, 'wda', frame, size)
  }
  if (target.id.length !== 36 || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(target.id)) return
  const binary = await localAxe()
  check(current)
  if (!binary) return
  const run = async (verb: 'describe-ui' | 'displays') => {
    const result = await startIosCommand(binary, ['--output', 'json', verb, '--udid', target.id], current,
      { timeout: 9_000, maxBytes: maxReply }).done
    check(current)
    if (!result.ok) throw unavailable()
    return JSON.parse(result.stdout.toString('utf8')) as unknown
  }
  const source = await run('describe-ui')
  const display = record(record(record(await run('displays')).data).result).activeScreen
  const { width, height } = record(display)
  if (typeof width === 'number' && typeof height === 'number') return iosTree(source, 'axe', frame, { width, height })
}

/** One observation of the current view. No discovery, boot, input, or source fallback. */
export async function observe(target: MobileTarget, frame: LocalSimulatorFrame, source: 'tree' | 'ocr',
  current: () => boolean): Promise<MobileNode[]> {
  check(current)
  if (!validSize(frame) || (source !== 'tree' && source !== 'ocr')) throw unavailable()
  try {
    const nodes = await (source === 'tree' ? tree(target, frame, current) : observeOcr(frame, current))
    check(current)
    if (nodes) return nodes
  } catch {
    // Never pass backend errors, raw UI data, or local paths back to the caller.
    check(current)
  }
  throw unavailable()
}
