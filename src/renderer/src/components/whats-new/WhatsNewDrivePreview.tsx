import { useId, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowUp, Check, ChevronDown, Clock3, FileText, FolderArchive, Keyboard, Laptop,
  LayoutDashboard, Mic, Minus, Moon, Plus, Smartphone, Tablet, Upload, Wifi, X
} from 'lucide-react'
import headset from '../../../../asset/img/kun_headset.png'
import laptop from '../../../../asset/img/kun_laptop.png'
import rest from '../../../../asset/img/kun_rest.png'
import coast from '../../assets/whats-new-coast.svg?url'
import { sendTimes, type PreviewOptions } from './WhatsNewDriveCaption'
import type { WhatsNewDriveDestination } from './WhatsNewDriveHighlights'

function WindowDots(): ReactElement {
  return <span className="wnv-dots"><i /><i /><i /></span>
}

function Cursor(): ReactElement {
  return (
    <svg className="wnv-mouse" viewBox="0 0 30 32">
      <path d="M4 2 26 17.8l-9.2 1 5.2 9-5 2.5-5.1-9.2-6.3 6Z" fill="#16222b" stroke="white" strokeWidth="2.1" strokeLinejoin="round" />
    </svg>
  )
}

function IslandCover(): ReactElement {
  const { t } = useTranslation('common')
  return (
    <>
      <img className="wnv-land" src={coast} alt="" />
      <div className="wnv-cover"><b>{t('whatsNewDeckIsland')}</b><small>ISLAND JOURNAL</small></div>
    </>
  )
}

function KunDiveScene({ input, mode }: Pick<PreviewOptions, 'input' | 'mode'>): ReactElement {
  const { t } = useTranslation('common')
  const typing = input === 1
  return (
    <div className="wnv-scene" data-input={typing ? 'text' : 'voice'}>
      <div className="wnv-appwin">
        <div className="wnv-appbar">
          <WindowDots />
          <div className="wnv-title"><LayoutDashboard />{t('whatsNewDeckIsland')}</div>
          <div className="wnv-zoom"><Minus />85%<Plus /></div>
          <div className="wnv-exporter"><Upload />{t('canvasMenuExport')}<ChevronDown /></div>
        </div>
        <div className="wnv-canvas">
          <div className="wnv-art" data-caption={`01 · ${t('whatsNewDeckCover')}`}><IslandCover /></div>
          <div className="wnv-art wnv-second" data-caption={`02 · ${t('whatsNewDeckRoute')}`}>
            <section>
              <small>DAY 01 / 7.2 KM</small>
              <h3>{t('whatsNewDeckWalk')}</h3>
              <p>{t('whatsNewDeckWalkText')}</p>
            </section>
            <img className="wnv-land" src={coast} alt="" />
          </div>
        </div>
      </div>
      <div className="wnv-choice">
        <small>{t('designExportAllBoards', { count: 2 })}</small>
        <div className="wnv-row wnv-focus">
          <FileText />{t('designExportMultiPdf')}<span className="wnv-pointer" />
          {mode === 1 && <span className="wnv-rehearsal">{t('whatsNewDeckStep')}</span>}
        </div>
        <div className="wnv-row"><FolderArchive />{t('designExportHtmlZip')}</div>
        <Cursor />
      </div>
      <div className="wnv-dive">
        <span className="wnv-orb">{typing ? <Keyboard /> : <Mic />}</span>
        <span className="wnv-question">{t('whatsNewDeckQuestion')}</span>
        {!typing && <span className="wnv-audio"><i /><i /><i /><i /><i /><i /><i /><i /><i /></span>}
      </div>
      <img className="wnv-mascot" src={headset} alt="" />
    </div>
  )
}

function ScheduleScene({ time }: Pick<PreviewOptions, 'time'>): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="wnv-scene" data-time={time}>
      <svg className="wnv-dusk" viewBox="0 0 640 360">
        <g fill="#fffff4">
          <path d="M169 42q1 9 8 10-7 1-8 10-2-9-9-10 7-1 9-10M264 61q1 8 6 9-5 0-6 8-1-7-6-8 5-1 6-9M61 142q1 8 7 9-6 1-7 9-1-8-7-9 6-1 7-9" />
          <circle cx="51" cy="36" r="1.7" /><circle cx="235" cy="98" r="2.2" /><circle cx="142" cy="114" r="1.4" />
          <circle cx="302" cy="35" r="1.6" /><circle cx="197" cy="32" r="1.3" /><circle cx="92" cy="126" r="1.8" />
          <circle cx="34" cy="96" r="1.3" /><circle cx="289" cy="137" r="1.8" />
        </g>
        <g fill="currentColor">
          <path opacity=".22" d="M0 156q45 3 86 11c49 10 58 23 99 17 44-10 87-39 158-48s116 29 180 12q67-8 117 0v212H0Z" />
          <path opacity=".42" d="M0 190q72-25 139 9t130 7q52-24 95-19t99-29q125-36 177-36v238H0Z" />
          <path opacity=".58" d="M0 190q44 3 113 38t185-5q186-53 342-22v159H0Z" />
        </g>
        <path fill="#fff8e8" opacity=".7" d="M182 113c17-6 32-3 40-7s20-6 30-2 27 1 35 5l-12 2zM16 129c11 0 17-9 41-7l21 5z" />
      </svg>
      <svg className="wnv-moon" viewBox="0 0 60 60"><path d="M33 3A27 27 0 1 0 57 34 23 23 0 0 1 33 3Z" fill="#fffdf1" /></svg>
      <div className="wnv-draft">
        <div className="wnv-message">{t('whatsNewDeckFerry')}</div>
        <div className="wnv-row">
          <Plus /><span>{t('workspaceModeChatsLabel')}<ChevronDown /></span>
          <span className="wnv-push wnv-later"><Clock3 />{time === 2 ? '00:35' : t(sendTimes[time])}</span>
          <span className="wnv-roundup"><ArrowUp /></span>
        </div>
      </div>
      <img className="wnv-mascot" src={rest} alt="" />
      <div className="wnv-timebox">
        <div className="wnv-row wnv-top"><Clock3 />{t('scheduledSend.title')}<X className="wnv-push" /></div>
        <div className="wnv-slots">
          {sendTimes.map((key, index) => (
            <span key={key} className="wnv-slot" data-on={time === index || undefined}>
              {index === 2 && <Moon />}{t(key)}
            </span>
          ))}
        </div>
        <div className="wnv-row wnv-alarm">
          <i /><span>{t('scheduledSend.autoSendIfMissed')}</span>
          <span className="wnv-confirm wnv-push">{t('scheduledSend.confirm')}</span>
        </div>
        <Cursor />
      </div>
    </div>
  )
}

function RemoteScene({ device }: Pick<PreviewOptions, 'device'>): ReactElement {
  const { t } = useTranslation('common')
  const gradient = useId()
  const phone = device === 1
  return (
    <div className="wnv-scene" data-device={phone ? 'phone' : 'tablet'}>
      <div className="wnv-computer">
        <div className="wnv-desktop">
          <svg className="wnv-wall" viewBox="0 0 340 210" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id={gradient} x2="1" y2=".35"><stop stopColor="#38689f" /><stop offset="1" stopColor="#849adb" /></linearGradient>
            </defs>
            <rect width="340" height="210" fill="#b2ccee" />
            <path fill={`url(#${gradient})`} d="M0 6Q139 218 340 36V210H0Z" />
            <path d="M-15 62Q100 221 349 83v139H0Z" fill="#4277b1" />
            <path d="M-37 161Q90 215 214 140T360 61v180H0Z" fill="#63abb9" />
            <path d="M-10 204Q135 214 249 129t110 29v64H0Z" fill="#295a7c" />
          </svg>
          <div className="wnv-rcpanel">
            <div className="wnv-row wnv-remote-title"><WindowDots />{t('whatsNewDeckCenter')}</div>
            <div className="wnv-row wnv-machine"><Laptop />MacBook Pro</div>
            <div className="wnv-row wnv-paired">
              {phone ? <Smartphone /> : <Tablet />}
              <span><b>{t('whatsNewDeckWireless')}</b><small>{phone ? 'iPhone' : 'iPad Air'} · {t('whatsNewDeckConnected')}</small></span>
              <Check className="wnv-push" />
            </div>
          </div>
        </div>
      </div>
      <div className="wnv-base" />
      <svg className="wnv-trace" viewBox="0 0 140 100" preserveAspectRatio="none">
        <path d="M30 55Q89-12 128 89" fill="none" stroke="#6c8ddd" strokeLinecap="round" strokeWidth="2" strokeDasharray="2 6" />
      </svg>
      <div className="wnv-bridge"><Wifi /></div>
      <div className="wnv-device"><div className="wnv-display"><IslandCover /></div></div>
      <img className="wnv-mascot" src={laptop} alt="" />
    </div>
  )
}

type Props = {
  feature: WhatsNewDriveDestination
  options: PreviewOptions
}

export function DrivePreview({ feature, options }: Props): ReactElement {
  if (feature === 'kundive') return <KunDiveScene input={options.input} mode={options.mode} />
  if (feature === 'scheduled-send') return <ScheduleScene time={options.time} />
  return <RemoteScene device={options.device} />
}
