import { useCanvasShapeStore } from "../canvas-shape-store"
import { createDefaultShape, type CanvasShape, type ShapeType } from "../canvas-types"
import { useDesignSystemStore } from "../design-system-store"
import type { DesignSystemTemplateKind, DesignSystemTemplateTone, TemplateFoundation } from './foundation'
import { bindTokens, tokenName } from './foundation'
export function button(
  foundation: TemplateFoundation,
  label: string,
  x: number,
  y: number,
  fillToken: string,
  textToken: string,
  parentId: string,
  affectedIds: Set<string>
): void {
  const btn = addShape('rect', {
    name: `${label} button`,
    x,
    y,
    width: 150,
    height: 52,
    cornerRadius: 0,
    fills: [{ type: 'solid', color: tokenColor(foundation, fillToken), opacity: 1 }],
    tokenBindings: bindTokens(foundation, { fill: fillToken, radius: 'radius/control' })
  }, parentId, affectedIds)
  if (btn) addLabel(foundation, label, x + 34, y + 14, btn, affectedIds, 'type/label', textToken)
}

export function progress(
  foundation: TemplateFoundation,
  x: number,
  y: number,
  filledWidth: number,
  token: string,
  parentId: string,
  affectedIds: Set<string>
): void {
  addShape('rect', {
    name: 'Progress track',
    x,
    y,
    width: 310,
    height: 10,
    fills: [{ type: 'solid', color: foundation.colors.elevated, opacity: 1 }],
    tokenBindings: bindTokens(foundation, { fill: 'surface/elevated' })
  }, parentId, affectedIds)
  addShape('rect', {
    name: 'Progress value',
    x,
    y,
    width: filledWidth,
    height: 10,
    fills: [{ type: 'solid', color: tokenColor(foundation, token), opacity: 1 }],
    tokenBindings: bindTokens(foundation, { fill: token })
  }, parentId, affectedIds)
}

export function iconButton(
  foundation: TemplateFoundation,
  icon: string,
  x: number,
  y: number,
  fillToken: string,
  parentId: string,
  affectedIds: Set<string>
): void {
  const buttonId = addShape('rect', {
    name: `${icon} icon button`,
    x,
    y,
    width: 52,
    height: 52,
    cornerRadius: 0,
    fills: [{ type: 'solid', color: tokenColor(foundation, fillToken), opacity: 1 }],
    tokenBindings: bindTokens(foundation, { fill: fillToken, radius: 'radius/control' })
  }, parentId, affectedIds)
  if (buttonId) addIcon(foundation, icon, x + 16, y + 16, buttonId, affectedIds)
}

export function addIcon(
  foundation: TemplateFoundation,
  icon: string,
  x: number,
  y: number,
  parentId: string,
  affectedIds: Set<string>
): void {
  addShape('text', {
    name: `${icon} icon`,
    x,
    y,
    width: 34,
    height: 28,
    textContent: iconGlyph(icon),
    fontSize: 24,
    fontFamily: 'JetBrains Mono, ui-monospace, monospace',
    fontWeight: 700,
    fontColor: tokenColor(foundation, 'text/muted'),
    tokenBindings: bindTokens(foundation, { 'text-color': 'text/muted', font: 'type/label' })
  }, parentId, affectedIds)
}

export function addLabel(
  foundation: TemplateFoundation,
  text: string,
  x: number,
  y: number,
  parentId: string,
  affectedIds: Set<string>,
  fontToken = 'type/label',
  colorToken = 'text/muted'
): void {
  addShape('text', {
    name: `${text} label`,
    x,
    y,
    width: Math.max(90, text.length * 14),
    height: 34,
    textContent: text,
    fontSize: 20,
    fontFamily: 'JetBrains Mono, ui-monospace, monospace',
    fontWeight: 600,
    lineHeight: 1.2,
    fontColor: tokenColor(foundation, colorToken),
    tokenBindings: bindTokens(foundation, { font: fontToken, 'text-color': colorToken })
  }, parentId, affectedIds)
}

export function addShape(
  type: ShapeType,
  patch: Partial<CanvasShape>,
  parentId: string | undefined,
  affectedIds: Set<string>
): string | null {
  const shape = createDefaultShape(type, patch.x ?? 0, patch.y ?? 0)
  Object.assign(shape, patch)
  useCanvasShapeStore.getState().addShape(shape, parentId)
  affectedIds.add(shape.id)
  return shape.id
}

export function tokenColor(foundation: TemplateFoundation, token: string): string {
  const found = useDesignSystemStore.getState().getToken(tokenName(foundation, token))
  return found?.kind === 'color' ? found.value : '#FFFFFF'
}

export function fontStack(template: DesignSystemTemplateKind | undefined, tone: DesignSystemTemplateTone | undefined): TemplateFoundation['fonts'] {
  if (template === 'game' || tone === 'playful') {
    return {
      headline: 'Montserrat, Inter, system-ui, sans-serif',
      body: 'Plus Jakarta Sans, Inter, system-ui, sans-serif',
      label: 'JetBrains Mono, ui-monospace, monospace'
    }
  }
  if (tone === 'editorial' || template === 'portfolio') {
    return {
      headline: 'Fraunces, Georgia, serif',
      body: 'Inter, system-ui, sans-serif',
      label: 'JetBrains Mono, ui-monospace, monospace'
    }
  }
  return {
    headline: 'Inter, system-ui, sans-serif',
    body: 'Plus Jakarta Sans, Inter, system-ui, sans-serif',
    label: 'JetBrains Mono, ui-monospace, monospace'
  }
}

export function iconGlyph(icon: string): string {
  switch (icon) {
    case 'home':
      return 'H'
    case 'magnifier':
      return 'Q'
    case 'user':
      return 'U'
    case 'spark':
      return '*'
    case 'shapes':
      return 'A'
    case 'tag':
      return 'T'
    case 'trash':
      return 'X'
    case 'edit':
      return 'E'
    default:
      return '.'
  }
}

export function cleanName(value: string | undefined): string {
  return value?.trim().slice(0, 80) ?? ''
}

export function positive(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

export function finite(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
