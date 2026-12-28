import { useCallback, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ArrowRight, CircleAlert, Minus, Monitor, Plus, Search } from 'lucide-react'
import { KubaiGlobe as Globe2, KubaiRefresh as RefreshCw, KubaiSmartphone as Smartphone } from '../icons/kubai-main-icons'
import { CANVAS_PARTITION } from '@shared/canvas-browser'
import { DEV_PREVIEW_PARTITION } from '@shared/dev-preview-capture'
import { devPreviewUrlRejectionReason } from '@shared/dev-preview-url'
import { canUseElectronWebviewEnvironment } from '../../lib/dev-preview-panel'
import { useCanvasBrowser, type BrowserTab, type CanvasBrowserProps } from './canvas-browser-navigation'
import { BrowserTabs } from './canvas-browser-tabs'
import { BrowserFind } from './canvas-browser-find'
import { useConnections, releaseCanvas } from './canvas-connections'
import './canvas-browser.css'

const PHONE_WIDTH = 375

export function CanvasBrowser(props: CanvasBrowserProps): ReactElement {
  const { i18n } = useTranslation('common')
  const zh = i18n.language?.startsWith('zh')
  // Managed grants, approvals and evidence all refer to exactly one guest.
  // Reset the whole session across directories, cards and partition changes.
  return <div className="canvas-browser" key={JSON.stringify([props.root, props.id, !!props.managed])}
    inert={!props.active} aria-hidden={!props.active}
    onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}>
    {props.managed ? <BrowserSession {...props} zh={zh} /> :
      <BrowserTabs active={props.active} zh={zh} onSplit={props.onSplit}>
        {tab => <BrowserSession {...props} zh={zh} tab={tab} />}
      </BrowserTabs>}
  </div>
}

function BrowserSession(props: CanvasBrowserProps & { tab?: BrowserTab; zh: boolean }): ReactElement {
  const { t } = useTranslation('common')
  const { tab, zh } = props
  const selected = tab?.selected ?? true
  const visible = props.active && selected
  const supported = typeof window !== 'undefined' && canUseElectronWebviewEnvironment({
    openExternalAvailable: typeof window.kunGui?.openExternal === 'function',
    userAgent: window.navigator.userAgent
  })
  const browser = useCanvasBrowser(props, tab)
  const { states } = useConnections()
  const state = states.find(s => s.instance === browser.instance && s.phase !== 'ended')
  const approval = state?.approval
  const rect = approval?.rect
  const [finding, setFinding] = useState(false)
  const closeFind = useCallback(() => setFinding(false), [])
  const canFind = !!(visible && supported && browser.seed && !browser.failure && (!props.managed || browser.instance))
  const [zoom, setZoom] = useState(100)
  const [mobile, setMobile] = useState(false)
  const [scale, setScale] = useState(1)
  const stage = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = stage.current
    if (!mobile || !element || !visible) return
    // Layout pixels only: the canvas transform already scales the whole card.
    const fit = (): void => {
      if (element.clientWidth) setScale(Math.min(1, element.clientWidth / PHONE_WIDTH))
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [mobile, visible])
  useLayoutEffect(() => { if (!canFind) closeFind() }, [canFind, closeFind])

  // Native zoom can propagate across same-origin guests in the preview
  // partition. Resize the viewport inversely and scale only this frame.
  const factor = zoom / 100
  const displayScale = (mobile ? scale : 1) * factor
  const findLabel = zh ? '页内查找' : 'Find in page'
  const zoomIn = zh ? '放大网页' : 'Zoom in'
  const zoomOut = zh ? '缩小网页' : 'Zoom out'
  const resetZoom = zh ? '重置网页缩放' : 'Reset zoom'

  const reason = browser.invalid && devPreviewUrlRejectionReason(browser.draft)
  const error = reason === 'metadata' ? t('browserMetadataBlocked')
    : reason === 'scheme' ? t('browserSchemeBlocked') : t('browserInvalidUrl')
  const viewport = mobile ? (zh ? '自适应宽度' : 'Fit width') : (zh ? '移动视口 · 375px' : 'Mobile · 375px')
  return (
    <>
      {selected && <div className="canvas-browser-controls" onPointerDownCapture={() => { if (state) releaseCanvas(state) }}
        onKeyDown={event => {
          if (!visible || event.nativeEvent.isComposing) return
          if (state) releaseCanvas(state)
          if (event.key === 'Escape') closeFind()
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && canFind) {
            event.preventDefault()
            setFinding(true)
            event.currentTarget.querySelector<HTMLInputElement>('[role=search] input')?.select()
          }
        }}>
      <div className="canvas-browser-bar">
        {props.managed && <span className="ic-managed" title={zh ? '独立的临时分区 · 仅限当前来源' : 'Temporary session · same origin only'}>{zh ? '受管' : 'Isolated'}</span>}
        <button type="button" title={t('browserBack')} aria-label={t('browserBack')}
          disabled={!browser.history.back} onClick={() => browser.travel('back')}><ArrowLeft /></button>
        <button type="button" title={t('browserForward')} aria-label={t('browserForward')}
          disabled={!browser.history.forward} onClick={() => browser.travel('forward')}><ArrowRight /></button>
        <button type="button" title={t('browserReload')} aria-label={t('browserReload')}
          disabled={!supported || !browser.seed} onClick={browser.reload}>
          <RefreshCw className={browser.loading && supported ? 'animate-spin' : undefined} />
        </button>
        <form onSubmit={event => { event.preventDefault(); browser.submit() }}>
          <Globe2 />
          <input aria-label={t('browserAddressPlaceholder')} placeholder={t('previewPortPlaceholder')}
            spellCheck={false} autoComplete="off" autoCapitalize="off" inputMode="url"
            autoFocus={visible && tab?.initial === false && !browser.seed}
            value={browser.draft} aria-invalid={browser.invalid} disabled={!supported}
            onFocus={event => event.target.select()}
            onBlur={() => { if (!browser.invalid) browser.restore() }}
            onChange={event => browser.edit(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) browser.restore()
            }} />
        </form>
        <button type="button" title={viewport} aria-label={viewport} aria-pressed={mobile}
          onClick={() => setMobile(value => !value)}>{mobile ? <Monitor /> : <Smartphone />}</button>
        <button type="button" title={findLabel} aria-label={findLabel} aria-expanded={finding} disabled={!canFind}
          onClick={() => setFinding(value => !value)}><Search /></button>
        <div className="canvas-browser-zoom">
          <button type="button" title={zoomOut} aria-label={zoomOut} disabled={zoom <= 50} onClick={() => setZoom(zoom - 10)}><Minus /></button>
          <button type="button" title={resetZoom} aria-label={resetZoom} onClick={() => setZoom(100)}>{zoom}%</button>
          <button type="button" title={zoomIn} aria-label={zoomIn} disabled={zoom >= 200} onClick={() => setZoom(zoom + 10)}><Plus /></button>
        </div>
      </div>
      {browser.invalid && <div className="canvas-browser-invalid" role="alert">{error}</div>}
      {finding && canFind && <BrowserFind zh={zh} guest={browser.guest} close={closeFind} />}
      </div>}
      <div ref={stage} className="canvas-browser-stage" aria-busy={supported && browser.loading}>
        {supported && browser.seed && (!props.managed || browser.instance) && (
          <div className="canvas-browser-frame" style={mobile || zoom !== 100 ? {
            width: mobile ? PHONE_WIDTH / factor : `${100 / factor}%`,
            height: `${100 / displayScale}%`, transform: `scale(${displayScale})`
          } : undefined}>
            <webview key={browser.mount} ref={browser.guest} partition={props.managed ? CANVAS_PARTITION + browser.instance : DEV_PREVIEW_PARTITION}
              webpreferences="contextIsolation=yes,nodeIntegration=no,sandbox=yes,webSecurity=yes,navigateOnDragDrop=no"
              src={browser.seed} />
            {approval && rect && <span className="ic-control-target" style={{ left: `${100 * rect.x / approval.width}%`,
              top: `${100 * rect.y / approval.height}%`, width: `${100 * rect.width / approval.width}%`,
              height: `${100 * rect.height / approval.height}%` }} />}
          </div>
        )}
        {!supported ? (
          <div className="canvas-browser-message" role="status">
            {zh ? '请在 Kun 桌面端打开网页' : 'Open this page in the Kun desktop app.'}
          </div>
        ) : browser.blocked ? (
          <div className="canvas-browser-message" role="alert"><CircleAlert />
            {zh ? '无法打开受管页面。请检查 Browser Use 开关、网络模式和目录；本地服务需使用本地开发模式。' : 'Cannot open this isolated page. Check Browser Use, network policy and folder. Local servers need local development mode.'}
            <button type="button" onClick={browser.reload}>{t('previewRetry')}</button>
          </div>
        ) : browser.failure ? (
          <div className="canvas-browser-message" role="alert">
            <CircleAlert />
            <strong>{t('browserLoadFailed')}</strong>
            {browser.failure.detail && <span>{browser.failure.detail}</span>}
            <button type="button" onClick={browser.reload}>{t('previewRetry')}</button>
          </div>
        ) : !browser.seed && (
          <div className="canvas-browser-message">
            <Globe2 />
            <span>{zh ? '在地址栏输入网址或本地端口' : 'Enter a URL or local port in the address bar.'}</span>
            <button type="button" onClick={() => browser.submit('localhost:5173')}>localhost:5173</button>
          </div>
        )}
      </div>
    </>
  )
}
