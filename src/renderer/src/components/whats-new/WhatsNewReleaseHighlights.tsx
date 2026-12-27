import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronRight, ListChecks, Sparkles, Wrench } from 'lucide-react'
import { firstSentence, isCatchAllItem, type ReleaseNoteItem } from '@shared/release-notes-summary'
import cheer from '../../../../asset/img/kun_cheer.png'
import magic from '../../../../asset/img/kun_magic.png'
import search from '../../../../asset/img/kun_search.png'
import wrench from '../../../../asset/img/kun_wrench.png'
import { WhatsNewDeck, type DeckCard, type DeckProps } from './WhatsNewDeck'
import './whats-new-release.css'

const mascots = [magic, search, cheer]

/** Keep references to the full notes so the details view can link back even after filtering. */
function pickRows(items: ReleaseNoteItem[]): ReleaseNoteItem[] {
  const rows = items.filter(item => !isCatchAllItem(item))
  const named = rows.filter(item => item.title)
  return (named.length ? named : rows).slice(0, 3)
}

type SceneProps = {
  items: ReleaseNoteItem[]
  page: number
  step: number
  fixes: boolean
  image?: string
}

/** Without custom artwork, illustrate the actual highlights or the currently selected step. */
function ReleaseScene({ items, page, step, fixes, image }: SceneProps): ReactElement {
  const { t } = useTranslation('common')
  const [failedImage, setFailedImage] = useState<string>()
  if (image && image !== failedImage) {
    return <img key={image} className="wnv-release-image" src={image} alt="" onError={() => setFailedImage(image)} />
  }
  const steps = items[page].steps
  const rows = steps?.length ? steps : items
  const active = steps?.length ? Math.max(0, step - 1) : page
  const start = Math.max(0, Math.min(active - 1, rows.length - 3))
  const Icon = steps?.length ? ListChecks : fixes ? Wrench : Sparkles
  return (
    <div className="wnv-scene wnv-release" data-tone={fixes ? 'fixes' : page}>
      <div className="wnv-release-window">
        <div className="wnv-release-bar">
          <Icon />{t(steps?.length ? 'whatsNewDeckDemo' : fixes ? 'whatsNewFixes' : 'whatsNewHighlights')}
          <span className="wnv-dots"><i /><i /><i /></span>
        </div>
        {rows.slice(start, start + 3).map(({ title, body }, index) => {
          const position = start + index
          return (
            <div key={position} className="wnv-release-row" data-current={position === active || undefined}>
              <span>{step && position < active ? <Check /> : String(position + 1).padStart(2, '0')}</span>
              <b>{title || body}</b>
              {position === active && <ChevronRight />}
            </div>
          )
        })}
      </div>
      <img className="wnv-mascot" src={fixes ? wrench : mascots[page]} alt="" />
    </div>
  )
}

/** Release text supplies content, never navigation or executable markup. */
export function WhatsNewReleaseHighlights(props: DeckProps): ReactElement {
  const { t } = useTranslation('common')
  const { summary, content } = props
  const features = pickRows(summary.features)
  const fixes = !features.length && Boolean(summary.fixes.length)
  const source = fixes ? summary.fixes : summary.features
  const selected = fixes ? pickRows(source) : features
  // Even a note made up entirely of catch-all rows still has a way into All updates.
  const items = selected.length ? selected : source.slice(0, 1)
  const cards = items.map((item, page): DeckCard => {
    const number = page + 1
    const category = t(fixes ? 'whatsNewFixes' : 'whatsNewDeckFeatures')
    return {
      id: `release-${number}`,
      item,
      title: item.title && !isCatchAllItem(item) ? item.title : category,
      caption: item.body ? <p>{firstSentence(item.body)}</p> : null,
      steps: item.steps,
      scene: step => (
        <ReleaseScene
          items={items} page={page} step={step} fixes={fixes}
          image={content.previews?.[step ? `${number}-${step}` : number]}
        />
      )
    }
  })
  return <WhatsNewDeck {...props} cards={cards} />
}
