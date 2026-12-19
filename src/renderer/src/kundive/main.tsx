import { createRoot } from 'react-dom/client'
import { KundivePanel } from './KundivePanel'
import { panelCopy } from './panel-copy'
import './panel.css'
import './float.css'
import './hud.css'

const api = window.kundivePanel
createRoot(document.getElementById('root')!).render(api
  ? <KundivePanel api={api} />
  : <p role="alert">{panelCopy(navigator.language).t.failed}</p>)
