/** Short, mutually exclusive labels share a grid cell. The widest translation
 * sizes the action even before it is used; only the current one is exposed. */
export function ActionLabel({ labels, active }: { labels: readonly string[]; active: number }) {
  return (
    <span className="inline-grid min-w-0 items-center justify-items-center whitespace-normal [overflow-wrap:anywhere]">
      {labels.map((label, index) => (
        <span key={index} aria-hidden={index !== active || undefined}
          className={index === active ? '[grid-area:1/1]' : 'invisible [grid-area:1/1]'}>
          {label}
        </span>
      ))}
    </span>
  )
}
