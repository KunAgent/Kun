# Design Interactive Canvas
Copyright (c) 2026 KunAgent. Licensed under the MIT License.

## Purpose
Guide interactive 2D graphics prototypes—such as node editors, annotation tools, seating/floor plans, and generative vector visualizations—inside Kun Design HTML boards and component prototypes.

## Library Selection
- **Native Canvas 2D / Inline SVG + `KunMotion.ola`**: preferred default for lightweight interactive graphs, floor plans, or scrubbers when offline zero-dependency delivery matters most.
- **`Konva.js`**: use for multi-layer interactive 2D editors requiring hit-testing, drag-and-drop, resize/rotate transformers, zoom/pan stages, and selection boxes.
- **`Two.js`**: use for crisp procedural 2D vector art, morphing geometric illustrations, and renderer-agnostic (SVG / Canvas / WebGL) creative visuals.

## Engineering Rules
1. **DPR & Resize Awareness**: observe the container with `ResizeObserver` and scale canvas backing stores by `window.devicePixelRatio` so shapes remain razor-sharp when the user resizes the design frame.
2. **Explicit Toolbar & Inspector**: pair the 2D stage with domain-specific controls (zoom reset, snap-to-grid toggle, layer/property inspector, undo/redo) rather than leaving an unexplained blank canvas.
3. **CSP & Fallback**: if loading `konva` or `two.js` from a CDN in `design_component`, declare the exact origin in `resourcePolicy.scriptOrigins` and render a static SVG preview fallback if the script cannot load.
4. **Export Readiness**: keep canvas frames cleanly composited on an explicit background so Kun's `gifenc`-based GIF exporter or PNG capture produces clean deliverables.
