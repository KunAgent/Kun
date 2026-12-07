// Copyright (c) 2026 Kubai087 and the Kubai Icons contributors (MIT License).
// React component wrapper for kubai-line icons (default: solid-tint 1.8px + parent hover motion).

import { forwardRef, useEffect, useId, useMemo, useRef, type ForwardRefExoticComponent, type RefAttributes, type SVGProps } from 'react'
import { KUBAI_LINE_DATA, type KubaiLineDef, type KubaiLineIconName, type KubaiLineLayer } from './kubai-line-data'
import { attachKubaiLineMotion } from './kubai-line-motion'

export type KubaiLineVariant = 'outline' | 'line-duo' | 'fill' | 'solid-tint'

export type KubaiLineIconProps = Omit<SVGProps<SVGSVGElement>, 'ref' | 'name'> & {
  size?: number | string
  strokeWidth?: number | string
  absoluteStrokeWidth?: boolean
  variant?: KubaiLineVariant
  /** 'parent' animates when hovering the enclosing button/link/tab; 'hover' animates on the SVG; 'none' disables motion. */
  trigger?: 'parent' | 'hover' | 'none'
}

export type KubaiLineIconComponent = ForwardRefExoticComponent<
  KubaiLineIconProps & RefAttributes<SVGSVGElement>
>

const DEFAULT_VARIANT: KubaiLineVariant = 'solid-tint'
const DEFAULT_STROKE = 1.8
const BG = 'var(--kl-bg, var(--ds-bg-main, #FFFFFF))'
const LIGHT = `var(--kl-light, color-mix(in srgb, currentColor 42%, ${BG}))`
const FILL = `var(--kl-fill, color-mix(in srgb, currentColor 20%, ${BG}))`

const n = (v: number): number => +(+v).toFixed(3)
const gapOf = (s: number): number => n(0.5 * s + 0.75)

const markupCache = new Map<string, string>()

function buildLineMarkup(def: KubaiLineDef, rawStroke: number, variant: KubaiLineVariant): string {
  const s = Number.isFinite(rawStroke) && rawStroke > 0 ? n(rawStroke) : DEFAULT_STROKE
  const cacheKey = `${def.name}|${s}|${variant}`
  const cached = markupCache.get(cacheKey)
  if (cached) return cached

  const geos = Object.keys(def.w).map(Number)
  const geo = geos.reduce((a, b) => (Math.abs(b - s) < Math.abs(a - s) ? b : a))
  const snap = def.w[String(geo)]
  const fill = variant === 'fill'
  const duo = variant === 'solid-tint'
  const two = variant === 'line-duo'
  const L = fill ? snap.f : snap.o
  const dark = 'currentColor'

  const ink = (l: KubaiLineLayer): string => {
    const c = two && l.lit ? LIGHT : dark
    return l.key === 'badge' ? `var(--ki-b, ${c})` : c
  }

  const byName: Record<string, KubaiLineLayer> = {}
  const byKey: Record<string, KubaiLineLayer> = {}
  for (const l of L) {
    byKey[l.key] = l
    if (!/^\d+$/.test(l.key)) byName[l.key] = l
  }

  const depth = (j: KubaiLineLayer, i: KubaiLineLayer): number | null => {
    if (!fill) return null
    let d = 0
    let cur: KubaiLineLayer | undefined = j
    while (cur && cur.on && d < 8) {
      d++
      cur = byName[cur.on]
      if (cur === i) return d
    }
    return null
  }

  const solidForm = (l: KubaiLineLayer): boolean => l.k === 'solid' || (l.k === 'shell' && fill)
  const shape = (l: KubaiLineLayer, c: string, extra = 0, filled = solidForm(l)): string => {
    const t = l.tf ? ` transform="${l.tf}"` : ''
    const sw = n((s + extra) / (l.sc ?? 1))
    const cap = l.cap === 'butt' && !extra ? 'butt' : 'round'
    if (!filled) {
      return `<path d="${l.d}" fill="none" stroke="${c}" stroke-width="${sw}" stroke-linecap="${cap}" stroke-linejoin="round" pathLength="1"${t}/>`
    }
    if (l.k === 'solid' && !extra) return `<path d="${l.d}" fill="${c}"${t}/>`
    const w = l.k === 'solid' ? n(extra / (l.sc ?? 1)) : sw
    return `<path d="${l.d}" fill="${c}" stroke="${c}" stroke-width="${w}" stroke-linejoin="round" pathLength="1"${t}/>`
  }

  const tagged = (l: KubaiLineLayer, svg: string): string =>
    `<g data-l="${l.key}"${l.ghost ? ' opacity="0"' : ''}>${svg}</g>`
  const box = 'maskUnits="userSpaceOnUse" x="-6" y="-6" width="36" height="36"><rect x="-6" y="-6" width="36" height="36" fill="#fff"/>'

  const bands = (i: number, bandInk: string): string[] => {
    const l = L[i]
    const B: string[] = []
    L.forEach((m, j) => {
      if (j <= i || m.part === l.part || depth(m, l)) return
      if (m.cutD) B.push(tagged(m, `<path d="${m.cutD}" fill="${bandInk}"${m.tf ? ` transform="${m.tf}"` : ''}/>`))
      else if (m.cut) B.push(tagged(m, `<path d="${m.cut.d}" fill="none" stroke="${bandInk}" stroke-width="${n(m.cut.w)}" stroke-linecap="round" pathLength="1"/>`))
      else if (m.gap || m.occ) B.push(tagged(m, shape(m, bandInk, 2 * gapOf(s), m.occ ? true : solidForm(m))))
    })
    return B
  }

  const clipMask = ([key, k, d]: [string, string, string?]): string => {
    const m = byKey[key]
    if (!m) return ''
    const t = m.tf ? ` transform="${m.tf}"` : ''
    if (k === 'strip') return tagged(m, `<path d="${d ?? ''}" fill="#000"${t}/>`) + bands(L.indexOf(m), '#fff').join('')
    const keep = k === 'in' ? m.d : k === 'out' ? `M-12 -12H36V36H-12Z${m.d}` : (d ?? '')
    return tagged(m, `<path d="${m.d}" fill="none" stroke="#000" stroke-width="${n((2 * s + 0.5) / (m.sc ?? 1))}" stroke-linecap="round" stroke-linejoin="round"${t}/>`)
      + tagged(m, `<path d="${keep}" fill="#fff" fill-rule="evenodd"${t}/>`) + bands(L.indexOf(m), '#fff').join('')
  }

  const defs: string[] = []
  const out: string[] = []
  const under: string[] = []
  const back: string[] = []

  L.forEach((l, i) => {
    const c = ink(l)
    const host = fill && l.on ? byName[l.on] : null
    if (host && ink(host) === c) return
    const cuts: string[] = []
    L.forEach((m, j) => {
      if (j <= i) return
      const d = depth(m, l)
      if (d) cuts.push(tagged(m, shape(m, d % 2 ? '#000' : '#fff')))
    })
    cuts.push(...bands(i, '#000'))
    if (duo && l.tint) {
      const holes = L.filter((m, j) => j > i && m.on === l.key && m.k !== 'line').map((m) => tagged(m, shape(m, '#000', 0, true)))
      let tint = `<g data-l="${l.key}"${l.ghost ? ' opacity="0"' : ''}><path d="${l.d}" fill="${FILL}"${l.tf ? ` transform="${l.tf}"` : ''}/></g>`
      if (cuts.length || holes.length) {
        defs.push(`<mask id="__K__-t${i}" ${box}${cuts.join('')}${holes.join('')}</mask>`)
        tint = `<g mask="url(#__K__-t${i})">${tint}</g>`
      }
      under.push(tint)
    }
    let piece = `<g data-l="${l.key}"${l.ghost ? ' opacity="0"' : ''}${l.vc != null ? ` data-vc="${l.vc}"` : ''}>${shape(l, c)}</g>`
    if (cuts.length) {
      defs.push(`<mask id="__K__-m${i}" ${box}${cuts.join('')}</mask>`)
      piece = `<g mask="url(#__K__-m${i})">${piece}</g>`
    }
    if (two && l.lit && l.clip) {
      l.clip.forEach((cItem, j) => {
        defs.push(`<mask id="__K__-c${i}-${j}" ${box}${clipMask(cItem)}</mask>`)
        piece = `<g mask="url(#__K__-c${i}-${j})">${piece}</g>`
      })
    }
    ;(two && l.lit ? back : out).push(piece)
  })

  if (duo) {
    for (const l of [...(snap.x || []), ...(snap.a || [])]) {
      under.push(`<g data-l="${l.key}"><path d="${l.d}" fill="${FILL}"${l.tf ? ` transform="${l.tf}"` : ''}/></g>`)
    }
  }

  const result = (defs.length ? `<defs>${defs.join('')}</defs>` : '')
    + `<g data-l="all">${under.join('')}${back.join('')}${out.join('')}</g>`
  markupCache.set(cacheKey, result)
  return result
}

const INTERACTIVE_ANCESTOR_SELECTOR = 'button, a, [role="button"], [role="tab"], [role="menuitem"], [role="switch"], [data-kubai-trigger]'

export const KubaiLineIcon = forwardRef<SVGSVGElement, KubaiLineIconProps & { name: KubaiLineIconName }>(
  function KubaiLineIcon(
    {
      name,
      size,
      width,
      height,
      strokeWidth,
      absoluteStrokeWidth: _absoluteStrokeWidth,
      variant = DEFAULT_VARIANT,
      trigger = 'parent',
      className,
      ...rest
    },
    forwardedRef
  ) {
    const def = KUBAI_LINE_DATA[name]
    const reactId = useId()
    const uid = useMemo(() => `kl${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`, [reactId])
    const localRef = useRef<SVGSVGElement | null>(null)

    const resolvedStroke = strokeWidth != null ? Number(strokeWidth) : DEFAULT_STROKE
    const innerHtml = useMemo(
      () => buildLineMarkup(def, resolvedStroke, variant).replace(/__K__/g, uid),
      [def, resolvedStroke, uid, variant]
    )

    useEffect(() => {
      const svg = localRef.current
      if (
        !svg ||
        trigger === 'none' ||
        !def.fx ||
        typeof svg.getAttribute !== 'function' ||
        typeof svg.querySelectorAll !== 'function' ||
        typeof svg.addEventListener !== 'function'
      ) {
        return
      }
      const ctl = attachKubaiLineMotion(svg, def.fx)
      const host = trigger === 'parent'
        ? ((typeof svg.closest === 'function' ? svg.closest(INTERACTIVE_ANCESTOR_SELECTOR) : null) || svg.parentElement || svg)
        : svg
      if (!host || typeof host.addEventListener !== 'function') {
        ctl.rest()
        return
      }
      let activeCount = 0
      const onEnter = (event: Event): void => {
        const pe = event as PointerEvent
        if (!pe.pointerType || pe.pointerType === 'mouse') {
          activeCount++
          ctl.hover(true)
        }
      }
      const onLeave = (event: Event): void => {
        const pe = event as PointerEvent
        if (!pe.pointerType || pe.pointerType === 'mouse') {
          activeCount = Math.max(0, activeCount - 1)
          if (!activeCount) ctl.hover(false)
        }
      }
      host.addEventListener('pointerenter', onEnter)
      host.addEventListener('pointerleave', onLeave)
      return () => {
        host.removeEventListener('pointerenter', onEnter)
        host.removeEventListener('pointerleave', onLeave)
        ctl.rest()
      }
    }, [def, innerHtml, trigger])

    const resolvedWidth = width ?? size ?? (className ? undefined : 16)
    const resolvedHeight = height ?? size ?? (className ? undefined : 16)

    return (
      <svg
        ref={(node) => {
          localRef.current = node
          if (typeof forwardedRef === 'function') forwardedRef(node)
          else if (forwardedRef) forwardedRef.current = node
        }}
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        width={resolvedWidth}
        height={resolvedHeight}
        fill="none"
        overflow="visible"
        data-kubai-icon={name}
        data-variant={variant}
        aria-hidden={rest['aria-label'] ? undefined : (rest['aria-hidden'] ?? true)}
        className={['kubai-line-icon', 'lucide', `lucide-${name}`, className].filter(Boolean).join(' ')}
        {...rest}
        dangerouslySetInnerHTML={{ __html: innerHtml }}
      />
    )
  }
)

export function createKubaiLineIcon(
  name: KubaiLineIconName,
  displayName?: string
): KubaiLineIconComponent {
  const Component = forwardRef<SVGSVGElement, KubaiLineIconProps>(function KubaiNamedIcon(props, ref) {
    return <KubaiLineIcon {...props} ref={ref} name={name} />
  })
  Component.displayName = displayName ?? `KubaiLine(${name})`
  return Component
}
