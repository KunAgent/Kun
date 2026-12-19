# Design 3D Showcase
Copyright (c) 2026 KunAgent. Licensed under the MIT License.

## Purpose
Build tactile 3D product showcases, tiltable spatial cards, and declarative HTML+3D hero scenes in Kun Design boards without sacrificing frame responsiveness or offline reliability.

## Choosing the Right 3D Tier
1. **Tier 1 (Default — Zero-dependency CSS 3D + `KunMotion.ola`)**:
   - Best for product cards, layered device mockups, isometric pricing/feature stacks, and interactive tilt lighting.
   - Use CSS `perspective`, `transform-style: preserve-3d`, `translateZ`, and `KunMotion.ola` for damped pointer tilt (`rotateX`/`rotateY`).
   - 100% offline, zero CSP exceptions, crisp text rendering.
2. **Tier 2 (Declarative Web Components — `LUME`)**:
   - Use when the brief explicitly asks for real WebGL lighting, PBR materials, or mixed DOM+WebGL 3D scenes (`<lume-scene>`, `<lume-box>`, `<lume-point-light>`).
   - When using `design_component` with a remote CDN for `lume`, explicitly declare the exact HTTPS origin in `resourcePolicy.scriptOrigins`.
   - Always render an immediate CSS 3D / SVG poster fallback inside the stage container so the hero never appears blank while scripts load or offline.

## Guardrails
- Keep 3D scenes bounded inside a responsive stage container (`aspect-ratio` / `min()` / `clamp()`) so canvas frame resizing never clips or overflows horizontally.
- Provide a visible camera/angle reset or preset switcher (`Front`, `Isometric`, `Exploded`) so reviewers can inspect states without relying solely on pointer drag.
- Honor `@media (prefers-reduced-motion: reduce)` by disabling continuous rotation and pointer tilt.
