# Design Motion Craft
Copyright (c) 2026 KunAgent. Licensed under the MIT License.

## Purpose
Replace flat, static UI mockups with purposeful, GPU-smooth, CSP-safe motion across Kun Design boards (`design_open`) and inline prototypes (`design_component`).

## Offline Runtime First (`window.KunMotion`)
Whenever an HTML board or component prototype references `KunMotion`, Kun automatically injects a zero-dependency inline runtime (`<script data-kun-motion-runtime>`) with zero external network requests:

- `KunMotion.spring(target, { x, y, scale, rotate, opacity }, { stiffness, damping, mass, from, onComplete })` — Motion-style physical spring transitions for tabs, drawers, popovers, toggles, and active indicators.
- `KunMotion.stagger(target, keyframes, { staggerMs, delay, duration, easing })` — WAAPI staggered entrance and state choreography.
- `KunMotion.ola(initial, dampingMs)` — Ola-style smooth damped numeric interpolation for pointer-following highlights, scroll progress bars, and live scrubber controls.
- `KunMotion.drawSvg(pathSelector, { duration, delay, staggerMs })` — Anime.js-style `stroke-dashoffset` SVG line/chart/signature reveal.
- `KunMotion.countTo(target, value, { from, duration, format })` — Smooth KPI counter interpolation.
- `KunMotion.prefersReducedMotion()` — Unified reduced-motion guard.

## Layered Motion Discipline
1. **Micro-interactions (≤200ms)**: button press scale, tab indicator spring slide, toggle switch snap, hover elevation.
2. **State & Layout Choreography (220–450ms)**: staggered card/list reveal, accordion/drawer disclosure, toast entry/exit, AI agent tree/trace expansion.
3. **Data & SVG Storytelling (400–700ms)**: SVG sparkline/path draw, KPI count-up, progress ring sweep.
4. **Lottie (optional)**: reserve `lottie-web` for compact brand marks, empty states, or success badges; always provide a crisp inline SVG fallback if offline or blocked by CSP.

## Hard Guardrails
- Animate only GPU-composited properties (`transform`, `opacity`, `clip-path`, `stroke-dashoffset`). Never animate `top`, `left`, `width`, `height`, `margin`, or `padding` inside `@keyframes`.
- Always include `@media (prefers-reduced-motion: reduce)` CSS fallbacks.
- Never hide critical content at `opacity: 0` without guaranteeing immediate visibility under reduced motion or script-free rendering.
- Keep layouts 100% responsive to arbitrary canvas frame resizing.
