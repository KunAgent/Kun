import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { bodyZoom, toLayoutPx } from '../../lib/body-zoom'
import { harnessDisplayName } from '../../lib/harness-display-name'
import { PROVIDER_ICON_ASSETS, type ProviderBrandIconKey } from '../provider-icon'
import { AgentIcon } from '../agent-icon'

const HOVER_OPEN_DELAY_MS = 140
const VIEWPORT_MARGIN_PX = 8
const TOOLTIP_GAP_PX = 7
const POINTER_INSET_PX = 11

const PROVIDER_BRAND_LABELS: Partial<Record<ProviderBrandIconKey, string>> = {
  ai302: '302.AI',
  aihubmix: 'AIHubMix',
  alibaba: 'Alibaba',
  anthropic: 'Anthropic',
  antigravity: 'Antigravity',
  azure: 'Azure OpenAI',
  baiducloud: 'Baidu Cloud',
  bedrock: 'Amazon Bedrock',
  cherryin: 'CherryIN',
  claude: 'Anthropic',
  codex: 'OpenAI',
  deepseek: 'DeepSeek',
  doubao: 'Doubao',
  fireworks: 'Fireworks',
  gemini: 'Google',
  grok: 'xAI',
  groq: 'Groq',
  huaweicloud: 'Huawei Cloud',
  kimi: 'Moonshot',
  litellm: 'LiteLLM',
  lmstudio: 'LM Studio',
  mimo: 'Xiaomi',
  minimax: 'MiniMax',
  mistral: 'Mistral',
  modelscope: 'ModelScope',
  nvidia: 'NVIDIA',
  ollama: 'Ollama',
  openai: 'OpenAI',
  opencodego: 'OpenCode Go',
  openrouter: 'OpenRouter',
  siliconflow: 'SiliconFlow',
  stepfun: 'StepFun',
  tencentcloud: 'Tencent Cloud',
  together: 'Together',
  vercel: 'Vercel',
  xai: 'xAI',
  zai: 'Z.ai',
  zenmux: 'ZenMux',
  zhipu: 'Zhipu'
}

export function resolveTurnIdentityTooltip(
  agentId: string | undefined,
  providerMark: ProviderBrandIconKey | undefined,
  model: string
): { primary: string; secondary?: string } | null {
  const cleanModel = model.trim()
  const usableModel = cleanModel && cleanModel.toLowerCase() !== 'auto' ? cleanModel : ''
  if (agentId) {
    const primary = harnessDisplayName(agentId)
    const secondary = usableModel && usableModel.toLowerCase() !== primary.toLowerCase()
      ? usableModel
      : undefined
    return { primary, secondary }
  }
  if (!providerMark) return null
  const brand = PROVIDER_BRAND_LABELS[providerMark]
  if (brand && usableModel && !usableModel.toLowerCase().startsWith(brand.toLowerCase())) {
    return { primary: brand, secondary: usableModel }
  }
  if (usableModel) return { primary: usableModel }
  return { primary: brand ?? providerMark }
}

function isFocusVisible(element: HTMLElement | null): boolean {
  if (!element) return false
  try {
    return element.matches(':focus-visible')
  } catch {
    return document.activeElement === element
  }
}

export function TurnIdentityBadge({
  agentId,
  providerMark,
  model,
  ariaLabel,
  exiting,
  onProviderIconError
}: {
  agentId?: string
  providerMark?: ProviderBrandIconKey
  model: string
  ariaLabel: string
  exiting: boolean
  onProviderIconError: (key: ProviderBrandIconKey) => void
}): ReactElement | null {
  const tooltip = resolveTurnIdentityTooltip(agentId, providerMark, model)
  const tipId = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const hoverTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)

  const clearHoverTimer = useCallback((): void => {
    if (hoverTimerRef.current !== undefined) {
      globalThis.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = undefined
    }
  }, [])

  const close = useCallback((): void => {
    clearHoverTimer()
    setPinned(false)
    setOpen(false)
  }, [clearHoverTimer])

  const locate = useCallback((): void => {
    const button = buttonRef.current
    const tip = tipRef.current
    if (!button || !tip) return
    const rect = button.getBoundingClientRect()
    const tipWidth = tip.offsetWidth
    const tipHeight = tip.offsetHeight
    // Match viewport measurements to the body portal's unscaled offset dimensions.
    const zoom = bodyZoom()
    const viewportWidth = toLayoutPx(window.innerWidth || 800, zoom)
    const mid = toLayoutPx(rect.left + rect.width / 2, zoom)
    const maxLeft = Math.max(VIEWPORT_MARGIN_PX, viewportWidth - tipWidth - VIEWPORT_MARGIN_PX)
    const left = Math.max(VIEWPORT_MARGIN_PX, Math.min(maxLeft, mid - tipWidth / 2))
    const aboveTop = toLayoutPx(rect.top, zoom) - tipHeight - TOOLTIP_GAP_PX
    const below = aboveTop < VIEWPORT_MARGIN_PX
    const top = below ? toLayoutPx(rect.bottom, zoom) + TOOLTIP_GAP_PX : aboveTop
    const maxPointer = Math.max(POINTER_INSET_PX, tipWidth - POINTER_INSET_PX)
    const pointer = Math.max(POINTER_INSET_PX, Math.min(maxPointer, mid - left))
    tip.style.left = `${left}px`
    tip.style.top = `${top}px`
    tip.style.setProperty('--tip-pointer', `${pointer}px`)
    tip.dataset.placement = below ? 'bottom' : 'top'
    tip.dataset.ready = 'true'
  }, [])

  useEffect(() => clearHoverTimer, [clearHoverTimer])

  useEffect(() => {
    if (exiting) close()
  }, [exiting, close])

  useLayoutEffect(() => {
    if (!open) return
    locate()
  }, [open, locate, tooltip?.primary, tooltip?.secondary])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null
      if (target && buttonRef.current?.contains(target)) return
      close()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', locate)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', locate)
    }
  }, [open, close, locate])

  if (!agentId && !providerMark) return null

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="ds-turn-identity"
        aria-label={ariaLabel}
        aria-describedby={open && tooltip ? tipId : undefined}
        aria-pressed={pinned}
        tabIndex={exiting ? -1 : undefined}
        onPointerEnter={(event) => {
          if (exiting || event.pointerType === 'touch') return
          clearHoverTimer()
          hoverTimerRef.current = globalThis.setTimeout(() => {
            hoverTimerRef.current = undefined
            setOpen(true)
          }, HOVER_OPEN_DELAY_MS)
        }}
        onPointerLeave={() => {
          clearHoverTimer()
          if (!pinned && !isFocusVisible(buttonRef.current)) setOpen(false)
        }}
        onFocus={() => {
          if (!exiting && isFocusVisible(buttonRef.current)) setOpen(true)
        }}
        onBlur={close}
        onClick={(event) => {
          if (exiting) return
          event.stopPropagation()
          clearHoverTimer()
          if (pinned) {
            close()
            return
          }
          setPinned(true)
          setOpen(true)
        }}
      >
        {agentId ? (
          <AgentIcon harnessId={agentId} size={13} />
        ) : providerMark ? (
          <>
            <span
              className="ds-turn-identity-mark"
              data-provider-icon={providerMark}
              aria-hidden="true"
              style={{
                WebkitMaskImage: `url("${PROVIDER_ICON_ASSETS[providerMark]}")`,
                maskImage: `url("${PROVIDER_ICON_ASSETS[providerMark]}")`
              }}
            />
            {/* CSS masks don't report load failures; observe the same bundled asset. */}
            <img
              hidden
              alt=""
              aria-hidden="true"
              src={PROVIDER_ICON_ASSETS[providerMark]}
              onError={() => onProviderIconError(providerMark)}
            />
          </>
        ) : null}
      </button>
      {open && tooltip && typeof document !== 'undefined'
        ? createPortal(
          <div ref={tipRef} id={tipId} role="tooltip" className="ds-turn-identity-tip">
            <span className="ds-turn-identity-tip-primary">{tooltip.primary}</span>
            {tooltip.secondary ? (
              <>
                <span className="ds-turn-identity-tip-dot" aria-hidden="true" />
                <span className="ds-turn-identity-tip-secondary">{tooltip.secondary}</span>
              </>
            ) : null}
          </div>,
          document.body
        )
        : null}
    </>
  )
}
