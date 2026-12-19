# Design to Video
Copyright (c) 2026 KunAgent. Licensed under the MIT License.

## Purpose
Convert existing Kun Design artifacts (`.kun-design/<docId>/<screenId>/v1.html`, `DESIGN.md` tokens, and canvas motion timelines) into reproducible, programmatic product demo videos or animated explainers—without mixing heavy video toolchains into live interactive HTML design boards.

## Engine Selection
| Target Output | Recommended Engine | Best For |
|---|---|---|
| SaaS launch / UI walkthrough / release reel | **Remotion** (`remotion-dev/skills`) | React-based compositions, frame-accurate UI zooms, kinetic typography, captions, and MP4/WebM rendering |
| Architecture / API / vector state explainer | **Motion Canvas** | TypeScript generator-driven vector diagrams, code diffs, and smooth state morphs |
| Mathematical / algorithmic / scientific explainer | **Manim** | Python procedural equations, graphs, and geometric proofs |
| Quick shareable motion snippet (≤10s) | **Kun Canvas GIF (`gifenc`)** | Direct lightweight GIF export from canvas motion timelines without a separate video build |

## Workflow
1. **Inventory Design Inputs**: read `DESIGN.md` (palette, typography, radii, motion tokens) and list the target `.kun-design` screens in story order.
2. **Storyboard Before Code**: define scene beats (`00:00` hook, core workflow transitions, callout highlights, closing CTA), total duration, aspect ratio (`16:9`, `9:16`, or `1:1`), and FPS (`30` or `60`).
3. **Preserve Visual Fidelity**: reuse exact color tokens, type hierarchy, and realistic domain copy from the design boards—never replace them with generic placeholder text.
4. **Render & Verify**: scaffold the video project in a dedicated workspace subdirectory (never inside `.kun-design/`), run the render or preview check, and report the output path, duration, resolution, and any skipped render steps.
