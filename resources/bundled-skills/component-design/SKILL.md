# Component Design
Copyright (c) 2026 KunAgent. Licensed under the MIT License.

## Purpose
Apply a coherent visual system, responsive behavior, interaction states, and accessibility to Kun components.

## Tool routing
| Tool or skill | Use |
|---|---|
| `design_system` | Create or apply project design tokens. |
| `design_validate` | Validate design-system usage. |
| `design_component` | Publish the component prototype. |
| `generate_image` | Create a needed local visual asset. |

## Workflow
1. Define hierarchy, content density, primary action, control semantics, and states.
2. Choose type, spacing, color, radius, hairline/shadow, and motion tokens before styling details.
3. Design mobile and desktop layouts intentionally.
4. Implement hover, focus, active/press, disabled, loading, empty, inline validation, success, and error states as relevant.
5. Self-check against the four core symptoms (cramped, no focus, muddy, stiff) and validate contrast, semantics, motion, and responsiveness.

## Visual & interaction craft
- **Geometry & surfaces**: keep one disciplined radius scale and compute nested radii concentrically (`innerRadius = outerRadius - padding`); prefer low-contrast hairline borders and layered faint shadows over thick outlines or dark smudges; apply optical alignment to visually asymmetric icons (e.g. play triangles).
- **Color & states**: reserve one accent for the single primary action; style status pills with a light same-hue tint (~8%), faint border, and deep shade text (or 6px semantic dots in compact rows); style disabled controls as flat matte muted surfaces with zero shadow; isolate destructive menu actions below a hairline divider in restrained crimson.
- **Type & data formatting**: use `font-variant-numeric: tabular-nums` on numbers, prices, counters, and timers; pair mixed-size numbers and units with `align-items: baseline`; differentiate dense lists by weight (600) rather than size; right-align shortcuts as quiet monospace keycaps and middle-truncate long filenames/paths.
- **Control semantics**: Tooltip for short read-only labels vs. Popover for clickable content; Modal for interrupting confirmations vs. Drawer to keep page context; Tabs for switching pages vs. Segmented control for switching views of the same data; Switch for immediate effect vs. Checkbox for form submit; put fixed units/prefixes inside input affixes and place validation errors directly under the offending field.
- **Motion & tactile polish**: use `cubic-bezier(0.32, 0.72, 0, 1)` ease-out or snappy springs, subtle press scale (`0.97`), trigger-corner `transform-origin` on dropdowns/popovers, viewport-edge flipping, width-locked loading buttons so sibling controls never jump, exit motion before reflow, and `prefers-reduced-motion` fallbacks.
- **AI component patterns** (when building AI/agent UI): collapse reasoning into a single thinking disclosure row, display attached context as removable chips above the composer, render tool calls as status rows, show inline red/green diffs, use undo toasts for reversible actions, and guard external/irreversible actions with an explicit approval gate.

## Completion gates
- Use one focal point, clear proximity spacing (space before dividers), and avoid nested-card clutter.
- Keep hit targets ≥40×40px while icons stay visually crisp, and lock media to uniform `aspect-ratio` with `object-fit: cover`.
- Use color as reinforcement, not the only signal.
- Keep remote resource policy least-privilege.

## Boundaries
- Do not depend on undocumented host CSS or runtime globals.
- Do not hide essential text in imagery or animation.

## Delivery
Lead with the outcome, name the evidence used for verification, and disclose any real limitation that remains.
