import { Check, Eraser, MoveUpRight, PenLine, Redo2, Square, Undo2 } from 'lucide-react'
import type { ReactElement } from 'react'
import { inkColors, inkWidths, type Brush } from './canvas-ink'
import './canvas-ink.css'

export const brushes = [
  ['pen', PenLine, '自由画笔', 'Freehand', 'P', '在空白处或窗口上绘制', 'Draw on the canvas or a window'],
  ['arrow', MoveUpRight, '箭头', 'Arrow', 'A', '按住 Shift 锁定到 45° 的倍数', 'Hold Shift to snap to 45° increments'],
  ['rect', Square, '矩形', 'Rectangle', 'R', '按住 Shift 绘制正方形', 'Hold Shift for a square'],
  ['eraser', Eraser, '橡皮擦', 'Eraser', 'E', '点击或拖动擦除整笔 · Esc 取消本次擦除', 'Click or drag to erase whole strokes · Esc to cancel']
] as const

const colors = [['朱红', 'Red'], ['琥珀', 'Amber'], ['青绿', 'Teal'], ['蓝色', 'Blue']]
const weights = [['细', 'Thin'], ['中', 'Medium'], ['粗', 'Thick']]

type Props = {
  brush: Brush; setBrush: (next: Brush) => void; zh: boolean
  canUndo: boolean; canRedo: boolean; step: (direction: 'undo' | 'redo') => void; done: () => void
}

export function InkToolbar({ brush, setBrush, zh, canUndo, canRedo, step, done }: Props): ReactElement {
  const erasing = brush.shape === 'eraser'
  const undo = zh ? '撤销标注' : 'Undo annotation'
  const redo = zh ? '重做标注' : 'Redo annotation'
  const finish = zh ? '完成' : 'Done'
  const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+'
  return <div className="ic-inkbar" role="group" aria-label={zh ? '标注工具' : 'Annotation tools'}>
    <div role="group" aria-label={zh ? '工具' : 'Tool'}>
      {brushes.map(([shape, Icon, cn, en, key, tip, help]) => <button key={shape} data-brush={shape}
        title={`${zh ? cn : en} (${key}) · ${zh ? tip : help}`} aria-label={zh ? cn : en} aria-keyshortcuts={key}
        aria-pressed={shape === brush.shape} onClick={() => setBrush({ ...brush, shape })}><Icon /></button>)}
    </div>
    <div role="group" aria-label={zh ? '颜色' : 'Color'}>
      {inkColors.map((color, i) => {
        const label = colors[i][zh ? 0 : 1]
        return <button key={color} data-color={color} disabled={erasing} title={label} aria-label={label}
          aria-pressed={color === brush.color} onClick={() => setBrush({ ...brush, color })}>
          <span className="ic-swatch" style={{ color }} />
        </button>
      })}
    </div>
    <div role="group" aria-label={zh ? '粗细' : 'Stroke width'}>
      {inkWidths.map((width, i) => {
        const label = `${weights[i][zh ? 0 : 1]} · ${width} px`
        return <button key={width} data-width={width} disabled={erasing} title={label} aria-label={label}
          aria-pressed={width === brush.width} onClick={() => setBrush({ ...brush, width })}>
          <span className="ic-weight" style={{ height: width }} />
        </button>
      })}
    </div>
    <div>
      <button disabled={!canUndo} data-ink-action="undo" onClick={() => step('undo')} aria-label={undo}
        aria-keyshortcuts="Meta+Z Control+Z" title={`${undo} (${mod}Z)`}><Undo2 /></button>
      <button disabled={!canRedo} data-ink-action="redo" onClick={() => step('redo')} aria-label={redo}
        aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z Control+Y" title={`${redo} (${mod}Shift+Z)`}><Redo2 /></button>
      <button data-ink-action="done" onClick={done} aria-label={finish} title={`${finish} (Esc)`} aria-keyshortcuts="Escape">
        <Check /><span>{finish}</span>
      </button>
    </div>
  </div>
}
