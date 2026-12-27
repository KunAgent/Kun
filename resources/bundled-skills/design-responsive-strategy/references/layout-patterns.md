# Change the shape, keep the task

- **Record list:** use one record per item with visible field labels in the compact layout. A semantic list of `dl` records can become a multi-column grid without changing the DOM. In an actual data table retain `th`, `scope`, sort state and an accessible name. Do not hide headers from assistive technology or rely on generated text alone. If users compare adjacent rows or columns, preserve the matrix inside a focusable, labeled scroll region with a visible scroll affordance; do not force cards.
- **Navigation:** keep the current destination and accessible labels when a sidebar becomes a rail. For a few primary destinations use labeled tabs on a compact screen; for a tree use a drawer with a named trigger, Escape and focus return. Do not move a focused control out from under the user.
- **List / detail:** when detail can no longer fit, show one pane with Back. Preserve filters, selected record and list scroll. Avoid rendering two active forms for one record.
- **Toolbar / form:** reserve space for the primary action first. Put low-frequency actions behind a named menu, never an inaccessible ellipsis. Stack fields before meaningful values are clipped. Provide explicit form labels, not only placeholders.
- **Touch and keyboard:** make required controls reachable by default, including on hybrid devices. Use hover only as an enhancement. Leave focus rings visible; avoid `display:none` on controls that should receive focus. Use generous coarse-pointer targets without enlarging the icon itself.

```css
.row-action { opacity: 1; }
@media (hover: hover) and (pointer: fine) {
  .row:not(:hover):not(:focus-within) .row-action { opacity: .65; }
}
@media (any-pointer: coarse) {
  .row-action { min-inline-size: 44px; min-block-size: 44px; }
}
```

**Mobile bottom actions:** let the form scroll and keep the submit action in normal flow or sticky in its own scroll region. If drawing edge-to-edge, use `viewport-fit=cover` with safe-area insets. Do not use `overflow:hidden` on the document to fake a fit. Dynamic viewport units follow browser chrome, not every software keyboard; check focus and the actual visible viewport before adding any JS workaround.

```css
.checkout { min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column; }
.checkout-actions { margin-block-start: auto; padding: 1rem; padding-bottom: max(1rem, env(safe-area-inset-bottom, 0px)); }
```
