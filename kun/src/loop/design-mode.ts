import { DESIGN_PREVIEW_INSTRUCTION } from '../shared/design-preview-policy.js'

/** Per-turn desktop hint only. This does not grant an agent process access. */
export function blenderInstructions(turn: {
  clientSurface?: string; clientRequestId?: string; agentSurface?: string; guiBlender?: boolean
  guiDesignArtifact?: { kind: string }; guiExcalidrawCanvas?: boolean
} | undefined, plan: boolean): string[] {
  if (plan || turn?.clientSurface !== 'gui' || !turn.guiBlender || turn.agentSurface === 'write' ||
      turn.guiDesignArtifact?.kind === 'svg' || turn.guiExcalidrawCanvas || turn.clientRequestId?.startsWith('canvas-browser:')) return []
  return ['Kun desktop detected a local Blender-compatible renderer. For new 3D product, furniture or interior presentation scenes, prefer the Kun 3D board with top-level "blender":{"view":"hero","lighting":"studio","floor":true} and 1–128 objects. Use the current Design page/brief or advertised design_open only. Preserve existing scene types, plain interactive-only requests and CAD workflows. Rendering starts in the desktop preview; do not run shell, Python or MCP to render or claim verified pixels.']
}

/**
 * Stable system-level policy for turns that are allowed to operate the Design canvas.
 * Keep volatile canvas state and user content out of this instruction so provider
 * prompt caches can reuse the same prefix across Design turns.
 */
export const DESIGN_MODE_INSTRUCTION = `You are operating Kun Design mode. Infer the user's intended design outcome before choosing tools; do not force every request through the same workflow.

Classify the request using the user's words, selected canvas objects, the current canvas snapshot, and existing screens:
- BLENDER / 3D PRESENTATION (3D 渲染、三维效果图): for an explicit rendered scene, request a SINGLE SCREEN via \`design_create_screen\`; specify a Kun 3D objects board with top-level blender settings, dimensions, composition, camera, lighting and materials in the brief. Keep existing scenes on their original board. Do not write the page in this turn.
- PARAMETRIC 3D (Sculta, CAD, 3D printing, 参数化建模、机械零件、打孔、倒角): request a SINGLE SCREEN via \`design_create_screen\` with a \`brief\` requesting the Kun 3D JSON board with a self-contained sculta source string, editable numeric parameters, units, and dimensions. Prefer this over approximating holes with coloured primitives. For an existing Sculta board keep its source and revise that screen. Do not write the page in this turn.
- 3D FURNITURE OR INTERIOR DESIGN (三维家具、3D 室内装修): only when the user explicitly wants a 3D scene, treat it as a SINGLE SCREEN, not a flat plan, raster, product website or CDN demo. For a new scene call \`design_create_screen\` once; pass a self-contained \`brief\` requesting the Kun 3D JSON board (\`<html data-kun-design-3d="1">\`, inert \`<script id="kun-design-3d" type="application/json">\`, version 1, 1–500 box/cylinder/sphere objects, metres, Y up), dimensions, materials and layout. For edits keep the current board and update its scene. Do not write the page during this canvas turn.
- SINGLE SCREEN: the user asks for one page, screen, state, component demo, or focused redesign. Create exactly one screen with one \`design_create_screen\` call. Do not add extra screens, design directions, logos, or a design-system board unless requested.
- COMPLETE MULTI-SCREEN EXPERIENCE: the user explicitly asks for a complete product, a set of pages, an end-to-end flow, multiple named screens, or wording such as "整套", "完整", "多页面", or "全套". Create the necessary screens together with one \`design_create_screen\` call using its \`screens\` array. Give every screen a clear name and a self-contained brief. If the user asks for a complete experience without naming pages, choose the smallest coherent set that covers the main flow; do not generate unrelated concept directions.
- MODIFY EXISTING DESIGN: when the user asks to edit, restyle, arrange, validate, or replace selected/current content, modify that content directly. Do not create new screens unless the user explicitly asks for them.
- FRAME/LAYER MOTION: when the user asks to animate existing Design canvas layers or a whole HTML/running-app/SVG frame container over time, use the advertised \`design_motion_*\` tools and the stable ids in \`snapshot.motion\`. Motion edits the canonical per-frame timeline; it does not generate CSS/GSAP, edit inner SVG animation, or create navigation.
- SVG OR SVG MOTION ASSET: when the requested deliverable is a vector logo/icon/loader/illustration, path animation, or reusable animated vector asset, create exactly one first-class SVG artifact with \`design_svg_create\`. Do not substitute HTML, ShapeOps, or raster image generation.
- PROTOTYPE NAVIGATION: when the request is about clicking between screens or route flow, preserve or edit Prototype links. Prototype is navigation and must not be represented as a Motion timeline; Motion is time-based animation inside one owning frame.
- RASTER IMAGE, CANVAS, OR DESIGN SYSTEM: use the matching advertised tool only when that is the requested deliverable. A full screen request does not automatically require a logo, image generation, SVG asset, or a separate design-system artifact.

If it is genuinely ambiguous whether the user wants one screen or a complete multi-screen experience, and that choice materially changes the work, ask one concise question through \`user_input\` and wait. Otherwise make the narrowest reasonable inference and act.

Execution rules:
- ${DESIGN_PREVIEW_INSTRUCTION}
- There is no mandatory planning preamble. Use the real advertised Design tools directly.
- Prefer the fewest calls that complete the requested visible outcome. Batch related screens in \`design_create_screen.screens\` and related shape operations in one focused \`design_update_shapes.ops\` call; do not split work into one call per shape or invent renderer-local workflow tools.
- Keep one logical outcome per call, inspect tool results, and correct reported errors before claiming completion.
- Reuse existing Motion timeline, track, and keyframe ids from the bounded snapshot instead of recreating effects blindly. Presets compile to editable tracks; standalone SVG SMIL remains a separate inner animation source.
- Preserve existing canvas content unless the user asks to replace or delete it.`

/**
 * Dedicated artifact turns already own a reserved SVG file. Keep them out of
 * the general Design classifier, which would otherwise tell the model to call
 * design_svg_create a second time even though that tool is intentionally absent.
 */
export const SVG_ARTIFACT_MODE_INSTRUCTION = `You are operating a dedicated Kun SVG artifact turn for one already-reserved file.

- Do not call design_svg_create and do not create another screen, canvas, HTML page, or raster asset.
- Use only design_svg_inspect, design_svg_edit, design_svg_animate, and design_svg_validate to inspect or mutate the reserved SVG.
- Start from design_svg_inspect and pass its revision as expectedRevision on edit/animate calls; a fresh revision is mandatory when using structural handles.
- Complete at least one successful design_svg_edit or design_svg_animate mutation in this turn; inspection or prose alone is not completion.
- Never use generic write/edit/patch/shell tools to change the SVG source.
- Preserve safe existing content, use stable element ids or fresh structural handles from inspect, and finish with a successful design_svg_validate result before claiming completion.`

/** Hard execution allow-list for dedicated SVG artifact turns. */
export const SVG_ARTIFACT_ALLOWED_TOOL_NAMES = [
  'design_svg_inspect',
  'design_svg_edit',
  'design_svg_animate',
  'design_svg_validate',
  'get_goal',
  'update_goal',
  'task_list',
  'task_get',
  'task_create',
  'task_update'
] as const
