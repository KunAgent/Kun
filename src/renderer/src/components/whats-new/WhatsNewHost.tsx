import { lazy, Suspense, useEffect, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { KUN_DEFAULT_AGENT_ID } from '@shared/rooms-api'
import i18n from '../../i18n'
import { useChatStore } from '../../store/chat-store'
import { openAgentConversation } from '../rooms/agent-chat-navigation'
import { loadWhatsNewContent, releaseNotesLanguage } from './whats-new-content'
import type { WhatsNewDestination } from './WhatsNewDialog'
import { openArtifactsPage } from '../../artifacts/artifact-library-store'
import { localKundivePlatform } from '../../kundive/platform'
import { isRemoteWeb } from '../../lib/remote-mobile'
import { openCurrentWhatsNew, useWhatsNewStore, type WhatsNewWorkbenchTarget } from './whats-new-store'
import { markOverviewTourPending, overviewReplacesNotice, useGuidedTourStore } from '../guided-tour/guided-tour-store'
import './whats-new.css'

const WhatsNewDialog = lazy(() => import('./WhatsNewDialog'))

/** Let the window settle before the dialog appears. */
const LAUNCH_DELAY_MS = 1_200
const HINT_DISMISS_MS = 6_000

let launchChecked = false

async function openWorkbenchTarget(target: WhatsNewWorkbenchTarget): Promise<void> {
  if (target === 'remote-center' && isRemoteWeb()) return
  const chat = useChatStore.getState()
  // Reuse the active conversation (including an unsent draft) when returning from Settings.
  if (chat.route === 'settings' && (chat.settingsReturnRoute === 'chat' || chat.settingsReturnRoute === 'ade')) {
    chat.closeSettings()
  } else if (chat.route !== 'chat' && chat.route !== 'ade') {
    await chat.openCode()
  }
  const { route } = useChatStore.getState()
  if ((route === 'chat' || route === 'ade') && !useWhatsNewStore.getState().open) {
    useWhatsNewStore.setState({ workbenchTarget: target })
  }
}

async function showLaunchNotice(): Promise<void> {
  const bridge = window.kunGui
  if (typeof bridge?.getReleaseNotice !== 'function') return
  const notice = await bridge.getReleaseNotice().catch(() => null)
  if (!notice) return
  if (overviewReplacesNotice(notice)) {
    // Updating across the Code / Work / 对话 redesign: the overview tour greets instead, and its
    // last card links back to these notes.
    markOverviewTourPending()
    useGuidedTourStore.getState().setReleaseNotesWaiting(true)
    await bridge.acknowledgeReleaseNotice?.(notice.version).catch(() => undefined)
    return
  }
  const content = await loadWhatsNewContent(notice, releaseNotesLanguage(i18n.language))
  useWhatsNewStore.getState().show(content)
  // Seen as soon as it is on screen: a later crash must not replay it.
  await bridge.acknowledgeReleaseNotice?.(notice.version).catch(() => undefined)
}

/**
 * Shows the post-update "what's new" dialog once per version. It waits for
 * first-run setup to close and for the active turn to finish, so it never
 * covers the setup wizard or interrupts a running reply.
 */
export function WhatsNewHost(): ReactElement | null {
  const { t } = useTranslation('common')
  const blocked = useChatStore((state) => state.initialSetupOpen || state.busy)
  const open = useWhatsNewStore((state) => state.open)
  const content = useWhatsNewStore((state) => state.content)
  const hint = useWhatsNewStore((state) => state.hint)

  useEffect(() => {
    if (blocked || launchChecked) return
    const timer = window.setTimeout(() => {
      launchChecked = true
      void showLaunchNotice()
    }, LAUNCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [blocked])

  useEffect(() => {
    if (!hint) return
    const timer = window.setTimeout(() => useWhatsNewStore.getState().dismissHint(), HINT_DISMISS_MS)
    return () => window.clearTimeout(timer)
  }, [hint])

  return (
    <>
      {open && content ? (
        <Suspense fallback={null}>
          <WhatsNewDialog
            content={content}
            onClose={() => useWhatsNewStore.getState().close()}
            onNavigate={(destination: WhatsNewDestination) => {
              const chat = useChatStore.getState()
              if (destination === 'notebook') {
                chat.setRoute('colab')
              } else if (destination === 'latex') {
                void chat.openWrite()
              } else if (destination === 'agents') {
                chat.openSettings('agentsHarnesses')
              } else if (destination === 'daily-notes') {
                void window.kunGui?.openDailyNotes?.()
              } else if (destination === 'widget-apps') {
                openArtifactsPage()
              } else if (destination === 'phone-link') {
                chat.openClaw()
              } else if (destination === 'kun-chat') {
                void openAgentConversation(KUN_DEFAULT_AGENT_ID).catch(() => chat.setRoute('agent-chat'))
              } else if (destination === 'model-sources') {
                chat.openSettings('providers')
              } else if (destination === 'code-simulator') {
                chat.setRoute('chat')
              } else if (destination === 'kundive') {
                if (!localKundivePlatform()) return
                if (typeof window.kundiveLauncher?.open === 'function') {
                  void window.kundiveLauncher.open().catch(() => chat.openSettings('laboratory'))
                } else {
                  chat.openSettings('laboratory')
                }
              } else if (destination === 'scheduled-send' || destination === 'remote-center') {
                void openWorkbenchTarget(destination).catch(error => chat.setError(String(error)))
              }
            }}
          />
        </Suspense>
      ) : null}
      {hint && !open ? (
        <div role="status" className="kun-wn-hint" data-whats-new-hint>
          <span>{t('whatsNewHint')}</span>
          <button type="button" className="kun-wn-hint-action" data-whats-new-reopen onClick={() => void openCurrentWhatsNew()}>
            {t('whatsNewHintReopen')}
          </button>
          <button
            type="button"
            className="kun-wn-hint-close"
            aria-label={t('whatsNewClose')}
            onClick={() => useWhatsNewStore.getState().dismissHint()}
          >
            <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
          </button>
        </div>
      ) : null}
    </>
  )
}
