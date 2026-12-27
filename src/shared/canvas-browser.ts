import { z } from 'zod'

// Only the trusted desktop workbench has this interface. No WebContents id,
// script, control selector, navigation command or raw tool call crosses it.
export const CANVAS_PARTITION = 'temp:kun-canvas-'
const instance = z.string().uuid()
const label = z.string().min(1).max(256)
const root = z.string().min(1).max(4096)
const turn = z.string().regex(/^canvas-browser:[\da-f-]{36}$/)
export const CanvasBrowserCommand = z.discriminatedUnion('op', [
  z.object({ op: z.literal('prepare'), root, card: label, url: z.string().url().max(8192) }).strict(),
  z.object({ op: z.literal('dispose'), instance }).strict(),
  z.object({ op: z.literal('inspect'), instance }).strict(),
  z.object({ op: z.literal('validate'), instance, capture: z.string().uuid() }).strict(),
  z.object({ op: z.literal('reserve'), instance, capture: z.string().uuid(), threadId: label,
    root, card: label, receiver: label, packet: z.string().uuid() }).strict(),
  z.object({ op: z.literal('decide'), instance, request: turn, decision: z.string().uuid(), allow: z.boolean() }).strict(),
  z.object({ op: z.literal('revoke'), instance, request: turn.optional() }).strict()
])
export type CanvasBrowserCommand = z.infer<typeof CanvasBrowserCommand>
export type CanvasRect = { x: number; y: number; width: number; height: number }
export type CanvasControl = {
  role: 'button' | 'heading' | 'status'; name: string; disabled: boolean; rect: CanvasRect; canClick: boolean
}
export type CanvasPagePreview = {
  capture: string; revision: string; generation: number; origin: string
  width: number; height: number; selection: string; nodes: CanvasControl[]; truncated: boolean
}
export type CanvasBrowserReply =
  | { ok: false; reason: 'policy' | 'unavailable' | 'busy' | 'expired' | 'changed' }
  | { ok: true; instance?: string; page?: CanvasPagePreview; request?: string }
export type CanvasBrowserState = {
  instance: string; card: string; receiver: string; request: string; threadId: string; packet: string
  phase: 'pending' | 'reading' | 'confirm' | 'acting' | 'ended'
  origin: string; turnId?: string; code?: string
  approval?: { decision: string; label: string; rect?: CanvasRect; width: number; height: number }
}
export interface CanvasBrowserApi {
  canvasBrowser: (input: CanvasBrowserCommand) => Promise<CanvasBrowserReply>
  onCanvasBrowserState: (handler: (state: CanvasBrowserState) => void) => () => void
}
