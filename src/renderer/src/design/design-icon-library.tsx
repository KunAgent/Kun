import { useId } from 'react'
import { KubaiLineIcon, type KubaiLineVariant } from '../components/icons/kubai-line-icon'
import type { KubaiLineIconName } from '../components/icons/kubai-line-data'
import { knownLucideIcon, loadLucideIconNames } from '../components/lucide-icon-catalog'
import { kubaiIcons, lucideIcons, sharedIconKeywords, type DesignIconEntry } from './design-icon-catalog'

export { iconLibraries } from './design-icon-catalog'
export type Collection = DesignIconEntry['collection']
type IconSet = {
  width?: number; height?: number
  icons: Record<string, { body: string; width?: number; height?: number; hidden?: boolean }>
}
// Explicit imports keep each offline collection in its own lazy chunk.
const loaders: Record<Exclude<Collection, 'kubai-line' | 'lucide'>, () => Promise<{ default: IconSet }>> = {
  heroicons: () => import('@iconify-json/heroicons/icons.json'),
  'radix-icons': () => import('@iconify-json/radix-icons/icons.json'),
  tabler: () => import('@iconify-json/tabler/icons.json'),
  ph: () => import('@iconify-json/ph/icons.json'),
  bi: () => import('@iconify-json/bi/icons.json')
}
export type LibraryIcon = DesignIconEntry & {
  drawing?: { body: string; width: number; height: number }
}

const aliases: Record<string, string> = {
  home: '首页 主页 house', house: '首页 主页 home', search: '搜索 查找', 'magnifying-glass': '搜索 查找 search',
  settings: '设置 齿轮 gear', gear: '设置 齿轮 settings', 'cog-6-tooth': '设置 齿轮 settings',
  trash: '删除 delete', 'trash-2': '删除 delete', user: '用户 个人', person: '用户 个人 user',
  copy: '复制', 'document-duplicate': '复制 copy', plus: '添加 新增', x: '关闭 close', 'cross-2': '关闭 close',
  heart: '喜欢 爱心', star: '收藏 星星', folder: '文件夹', download: '下载', upload: '上传',
  bell: '通知 铃铛', check: '确认 完成', pencil: '编辑 edit', send: '发送', 'paper-airplane': '发送 send'
}

const variants: Record<string, string> = {
  solid: '实心 填充', filled: '实心 填充', fill: '实心 填充', duotone: '双色 双层',
  bold: '粗线 加粗', light: '细线', thin: '极细 细线'
}

function iconKeywords(name: string): string {
  const suffix = /(?:-(?:16|20))?-(solid|filled|fill|duotone|bold|light|thin)$/.exec(name)
  const base = suffix ? name.slice(0, suffix.index) : name
  return [sharedIconKeywords(base), Object.hasOwn(aliases, base) ? aliases[base] : '', suffix && variants[suffix[1]]]
    .filter(Boolean).join(' ')
}

// The pinned Iconify sets only use <use> for local path definitions. Expand
// those paths so pasted SVGs remain portable in HTML editors without <use>.
function portableBody(body: string): string {
  if (!body.includes('<use')) return body
  const paths = new Map<string, string>()
  const expanded = body.replace(/<defs><path id="([\w-]+)" (.*?)\/><\/defs>/g, (_, id, attrs) => {
    paths.set(id, `<path ${attrs}/>`)
    return ''
  })
  return expanded.replace(/<use href="#([\w-]+)"\/>/g, (_, id) => paths.get(id) ?? '')
}

export async function loadIconLibrary(collection: Collection): Promise<LibraryIcon[]> {
  if (collection === 'kubai-line') return kubaiIcons
  if (collection === 'lucide') return lucideIcons(await loadLucideIconNames())
  const { default: data } = await loaders[collection]()
  // Iconify omits dimensions when they use the 16 x 16 default (Bootstrap).
  return Object.entries(data.icons).filter(([, icon]) => !icon.hidden).map(([name, icon]) => ({
    id: `${collection}:${name}`, collection, name, component: '',
    keywords: iconKeywords(name),
    drawing: { body: portableBody(icon.body), width: icon.width ?? data.width ?? 16, height: icon.height ?? data.height ?? 16 }
  }))
}

export type IconStyle = { size: number; color: string; variant: KubaiLineVariant; stroke: number }
export function DesignGlyph({ icon, style }: { icon: LibraryIcon; style: IconStyle }): React.JSX.Element | null {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const props = {
    'data-kun-icon': icon.id, 'data-kun-component': icon.component || undefined,
    'aria-hidden': true, color: style.color || undefined, width: style.size, height: style.size
  }
  if (icon.collection === 'kubai-line') {
    return <KubaiLineIcon {...props} name={icon.name as KubaiLineIconName} trigger="none" variant={style.variant} strokeWidth={style.stroke} />
  }
  if (icon.collection === 'lucide') {
    const Component = knownLucideIcon(icon.component)
    return Component ? <Component {...props} color={style.color || 'currentColor'} strokeWidth={style.stroke} /> : null
  }
  if (!icon.drawing) return null
  const { width, height, body } = icon.drawing
  // Only bundled JSON is used here, never HTML from a selection or prompt.
  return <svg {...props} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${width} ${height}`}
    dangerouslySetInnerHTML={{ __html: scopeIds(body, `ip${uid}`) }} />
}

function scopeIds(markup: string, prefix: string): string {
  return markup.replace(/(\bid="|url\(#)([\w-]+)/g, `$1${prefix}-$2`)
}

/** Clone the actual preview so the clipboard, AI reference and file edit agree. */
export function exportDesignGlyph(preview: SVGSVGElement): string {
  const clone = preview.cloneNode(true) as SVGSVGElement
  const instance = `ki-${crypto.randomUUID()}`
  clone.removeAttribute('class')
  clone.setAttribute('data-kun-icon-instance', instance)
  return scopeIds(clone.outerHTML, instance)
}
