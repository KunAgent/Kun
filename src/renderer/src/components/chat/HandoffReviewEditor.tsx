import { reviewText, sections, type HandoffReview, type ReviewField } from './handoff-review'
import './handoff-review.css'

export function HandoffReviewEditor({ draft, edit, zh, disabled }: {
  draft: HandoffReview
  edit: (next: HandoffReview) => void
  zh: boolean
  disabled?: boolean
}) {
  const preview = reviewText(draft, zh)
  const update = (field: ReviewField) => edit({ ...draft, fields: draft.fields.map(item => item.id === field.id ? field : item) })
  const roles = zh ? ['执行：按约束完成待办并验证。', '复核：只检查成果并报告问题，不修改文件。']
    : ['Execute: finish and verify pending work within the constraints.', 'Review only: check the work and report issues. Do not edit files.']
  return <div className="ds-handoff-review">
    <small>{zh ? '仅带入勾选的内容。请核对近期记录，勿填写凭据；文件仅限工作区相对路径，每行一个。'
      : 'Only checked sections are included. Verify recent records. Omit secrets and use one workspace-relative file per line.'}</small>
    {draft.fields.map((field, index) => {
      const section = sections[index]
      const label = zh ? section.zh : section.en
      return <div key={field.id} data-handoff-field={field.id}>
        <div className="ds-handoff-line">
          <label><input type="checkbox" checked={field.included} disabled={disabled}
            onChange={e => update({ ...field, included: e.target.checked })} />{label}</label>
          {field.id === 'role' ? roles.map((text, i) => <button type="button" key={text} disabled={disabled}
            aria-pressed={field.included && field.text === text} onClick={() => update({ ...field, included: true, text })}>
            {i === 0 ? (zh ? '执行' : 'Execute') : (zh ? '仅复核' : 'Review only')}</button>)
            : !field.included && <small>{field.text ? (zh ? '已排除' : 'Excluded') : (zh ? '勾选后补充' : 'Check to add')}</small>}
        </div>
        {field.included && <textarea aria-label={label} disabled={disabled} autoComplete="off" spellCheck={false}
          rows={Math.min(4, Math.max(2, field.text.split('\n').length))} maxLength={section.limit}
          value={field.text} onChange={e => update({ ...field, text: e.target.value })} />}
      </div>
    })}
    <strong>{zh ? '实际交接内容（已过滤）' : 'Final handoff (filtered)'} · {preview.length}/4000</strong>
    <div className="ds-handoff-output" data-handoff-output>{preview || (zh ? '请至少填写并选择一项。' : 'Select at least one nonempty section.')}</div>
  </div>
}
