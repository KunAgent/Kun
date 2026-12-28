# Interpolate without losing text zoom

Base sizes on the existing type and space tokens. For a heading or gutter with two target sizes `a` and `b` at two widths `w1 < w2` (all in the same unit), compute:

- `slope = (b - a) / (w2 - w1)`
- `intercept = a - slope * w1`
- In rem units: `clamp(a rem, intercept rem + (100 * slope)vw, b rem)` for an increasing range. Use `cqi` instead of `vw` for a descendant of an inline-size container. If starting with px, convert the bounds and intercept to rem using the design's baseline root size; don't force that size on the document.

Example: scale a heading from 1.5rem at 24rem to 2rem at 64rem. Slope = 0.0125; intercept = 1.2rem. At a 44rem frame the result is 1.75rem. Content in a smaller side panel should use the panel's inline size instead.

```css
.page-title { font-size: clamp(1.5rem, 1.2rem + 1.25vw, 2rem); line-height: 1.15; }
.panel { container-type: inline-size; }
.panel-title { font-size: 1.5rem; font-size: clamp(1.5rem, 1.2rem + 1.25cqi, 2rem); }
.page { padding-inline: clamp(1rem, .4rem + 2.5vw, 2rem); }
```

Prefer a narrower range or a stepped hierarchy when the intercept is small or negative. A formula alone does not prove zoom support. Check text at larger default font sizes and 200% zoom with long labels: wrap rather than crop. Preserve control legibility and touch targets; do not scale every row height, icon or input with the frame.
