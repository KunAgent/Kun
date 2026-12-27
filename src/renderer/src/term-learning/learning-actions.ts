import i18n from '../i18n'
import { useToastStore } from '../toast/toast-store'
import { persistLearningPreference } from './learning-preference'

const toastId = 'term-learning-preference'

export function learningSaveError(): void {
  useToastStore.getState().publish({
    id: toastId, tone: 'error', title: i18n.t('common:learningSaveError')
  })
}

export function changeLearningSetting(enabled: boolean): void {
  if (!persistLearningPreference(enabled)) return learningSaveError()
  const toast = useToastStore.getState()
  toast.dismiss(toastId)
  if (enabled) return
  toast.publish({
    id: toastId, tone: 'info', durationMs: 8500,
    title: i18n.t('common:learningOff'),
    description: i18n.t('common:learningRestore')
  })
}
