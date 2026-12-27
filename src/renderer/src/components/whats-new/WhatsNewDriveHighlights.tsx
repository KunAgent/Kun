import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight } from 'lucide-react'
import { localKundivePlatform } from '../../kundive/platform'
import { isRemoteWeb } from '../../lib/remote-mobile'
import { WhatsNewDeck, type DeckProps } from './WhatsNewDeck'
import { DriveCaption, driveSteps, type PreviewOptions } from './WhatsNewDriveCaption'
import { DrivePreview } from './WhatsNewDrivePreview'

const CARDS = [
  { id: 'kundive', title: 'whatsNewDriveKundiveTitle', action: 'whatsNewDriveKundiveAction' },
  { id: 'scheduled-send', title: 'whatsNewDriveScheduleTitle', action: 'whatsNewDriveScheduleAction' },
  { id: 'remote-center', title: 'whatsNewDriveRemoteTitle', action: 'whatsNewDriveRemoteAction' }
] as const

export type WhatsNewDriveDestination = typeof CARDS[number]['id']

type Props = DeckProps & { onSelect: (destination: WhatsNewDriveDestination) => void }

/** The interactive examples and real destinations belong to 0.4.11 only. */
export function WhatsNewDriveHighlights({ onSelect, ...props }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [options, setOptions] = useState<PreviewOptions>({ input: 0, mode: 0, time: 2, device: 0 })
  const cards = CARDS.map(({ id, title, action }, index) => {
    const available = id === 'kundive' ? Boolean(localKundivePlatform()) : id !== 'remote-center' || !isRemoteWeb()
    return {
      id,
      item: props.summary.features[index],
      title: t(title),
      caption: <DriveCaption feature={id} options={options} onChange={setOptions} />,
      scene: () => <DrivePreview feature={id} options={options} />,
      steps: driveSteps(t, id, options),
      action: available ? (
        <button type="button" className="kun-wn-jump" data-whats-new-action={id} onClick={() => onSelect(id)}>
          {t(action)} <ArrowUpRight size={15} aria-hidden="true" />
        </button>
      ) : id === 'kundive' && <small>{t('whatsNewDriveKundivePlatforms')}</small>
    }
  })
  return <WhatsNewDeck {...props} layout="drive" cards={cards} />
}
