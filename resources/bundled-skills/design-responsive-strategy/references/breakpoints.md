# Derive the transition from real content

1. Fix the task, not the device: what values must remain comparable and which controls must stay in sight? Try the longest localized data and the largest expected text setting.
2. Use the **content box of the actual parent**. For a row of order details, allow 11rem for customer, 7.5rem for reference, 6rem each for amount and status, three 0.75rem gaps and 0.5rem on each side of the row: 11 + 7.5 + 6 + 6 + 2.25 + 1 = 33.75rem (540px at a 16px root). Do not double-count padding already outside this box. Recompute when labels, fonts or actions change.
3. Keep the base usable without container queries. Only enhance descendants when space permits. A named wrapper needs an independent width from its parent; inline containment on a shrink-to-fit child can collapse it.

```css
.orders { container: orders / inline-size; min-inline-size: 0; }
.order { display: grid; gap: .75rem; padding-inline: .5rem; overflow-wrap: anywhere; }
.order > * { min-inline-size: 0; }
@container orders (width >= 33.75rem) {
  .order { grid-template-columns: minmax(11rem, 1fr) 7.5rem 6rem 6rem; }
}
```

For a page with a permanent 14rem nav, 1rem gap and 2rem total gutters, that row would require a viewport of at least 50.75rem. Allow a little headroom if keeping the row is more important than keeping the nav. Collapse the nav before losing the comparison. A second panel still changes the row via its parent, not via another global breakpoint.

**Review:** try 539, 540 and 541 CSS px at the *container*, then keep the frame wide and change only a splitter. Check the actual transition with zoom, a long unbroken reference, a negative currency amount and a localized status. Record the trigger, expected shape and any observed failure; do not describe unperformed checks as measurements. When CSS suffices, avoid resize listeners and duplicate markup.
