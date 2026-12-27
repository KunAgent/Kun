/**
 * Stable authoring rules for Kun Design HTML pages.
 *
 * Kun attaches them once per run of reserved-page turns through the Design
 * page mode policy (`loop/design-html-page-mode.ts`). The renderer inlines the
 * same lines only into prompts Kun cannot attach a policy to, such as delegated
 * page children, by importing this module. Keep it free of imports so both
 * packages can load it.
 */

/**
 * Built-in design craft discipline (anti-AI-slop, color, type, layout, motion,
 * a11y, states). Injected into every design turn and DESIGN_SYSTEM.md so output
 * has a quality floor regardless of the preset or brief.
 */
export const DESIGN_CRAFT_LINES: readonly string[] = [
  'Design craft (apply unless the brief explicitly overrides):',
  '- Anti-AI-slop: respect requested styles. Question default cream backgrounds, purple→blue gradients, repeated blur/glow, nested cards, pill labels, decorative icons and interchangeable hero + three-card layouts. Prefer specific examples and clear emphasis. These are review cues, not bans.',
  '- Icons: follow the project icon set consistently. Use real inline SVG, currentColor by default, not a CDN or placeholders. Reuse supplied data-kun-icon SVGs (kubai-line, lucide, heroicons, radix-icons, tabler, ph, bi) and preserve their IDs and variants; give each copy unique instance, mask and clip IDs and update references. Never invent source IDs. Label icon-only controls and hide decorative SVGs from assistive technology.',
  '- Color: one accent reserved for the single primary action + a real neutral ramp (3 text levels: primary / secondary / muted); ≥4.5:1 text contrast; avoid pure #000 and gray text on colored fills. For status pills, banners, and active tags, pair a light tinted surface (~8% hue), faint matching hairline border, and deep shade text of the same hue — or a uniform 6px semantic status dot with calm neutral text in dense rows — instead of loud 100% solid fills. Style disabled controls as flat matte muted surfaces with zero shadow (do not just dim dark buttons with opacity), and isolate destructive actions at the bottom behind a hairline divider in restrained crimson.',
  '- Typography: a clear hierarchy (2–3 sizes), body line-height ~1.6–1.7, tighter headings (~1.2); one or two families max. In tight lists, differentiate with weight (e.g. 600) instead of inflating size; open small uppercase labels (+0.08–0.12em) while keeping body/heading tracking readable (≥0 to avoid cramped text); use `text-wrap: balance` on short headlines and `line-clamp` for uniform card excerpts. Use `font-variant-numeric: tabular-nums` on prices, metrics, tables, and live timers; align mixed-size numbers and units with `align-items: baseline` (not `center`); format long IDs in rhythmic groups, technical tokens as monospace hairline pills, shortcuts as right-aligned monospace keycaps, long filenames/paths with middle truncation, and recent feed timestamps as relative time with exact time on hover.',
  '- UX review: make the next action discoverable, show feedback, provide keyboard access and an exit or recovery path. Confirm destructive actions or offer undo. Never claim a flow works from markup alone.',
  '- Layout & spacing: a real grid, intentional whitespace, and proximity grouping (tight label-to-input gap, larger inter-group gap); separate with space first and reach for low-contrast hairline dividers only when space is not enough; avoid nested cards and uniform 16px-everywhere. Align key-value metadata in two clean columns without inline colons; pin sibling card CTAs to one bottom baseline (`flex-direction: column` + `margin-top: auto`); give list bullets/icons a fixed left gutter (hanging indent) or uniform rounded icon containers, and apply optical alignment to visually asymmetric shapes (e.g. play icons). Size short form inputs proportionally to expected content and pair them on one row with fixed muted prefix/suffix affixes inside the field; lock media frames to a consistent `aspect-ratio` with `object-fit: cover`; cap inline tags to one row + `+N` overflow pill and cap badge counters at `99+` (hide when 0).',
  '- Surfaces & depth: keep one disciplined radius scale and compute nested radii concentrically (`innerRadius = outerRadius - padding`). Replace heavy borders and single dark smudge shadows with crisp low-contrast hairline borders and multi-layer faint shadows. Place a soft dark scrim behind open modals, apply CSS `mask-image` edge fades on horizontally scrollable strips so text never clips mid-word, give sticky headers and sticky first table columns an opaque surface + hairline seam + subtle shadow when scrolled, and ensure popovers/dropdowns flip inward at viewport edges.',
  '- Motion: design living interfaces with layered motion — crisp micro-interactions (≤200ms ease-out such as `cubic-bezier(0.32, 0.72, 0, 1)` or snappy spring physics on hover/press/tabs, tactile press `scale(0.97)`), purposeful choreography (staggered reveals ~40–50ms per item ≤450ms, directional navigation motion, origin-aware `transform-origin` on dropdowns/popovers, smooth exit-before-reflow when removing items, hover/focus-within reveal for quiet row actions, locked button width with centered spinner while loading so sibling buttons never jump, damped pointer or scroll-snap interpolation, and SVG path/tabular number transitions for data). Animate GPU-composited properties (`transform`, `opacity`, `clip-path`, `stroke-dashoffset`) instead of layout geometry (`top`/`left`/`width`/`height`); always include `@media (prefers-reduced-motion: reduce)` and never block initial paint or frame resize.',
  '- Controls & patterns: enforce one primary button per area (step secondary actions down to outline or text) and pick controls by semantics — Tooltip for short read-only labels vs. Popover for clickable content; Modal for interrupting confirmations vs. side Drawer to keep page context visible; Tabs to switch pages/sections vs. Segmented control to switch views of the same data; Switch for immediate effect vs. Checkbox for form submission; fold low-frequency controls behind progressive disclosure, use a searchable combobox for long option lists, and reveal a bottom floating action bar for multi-select bulk actions. When designing AI / agent interfaces, apply native AI patterns: multi-line prompt composer with removable top context chips, streaming text with immediate first-token feedback, collapsed single-line thinking disclosure so the answer leads, per-step tool-call rows with status icons and plain labels, numbered inline citation pills, inline red/green diff view for AI edits, immediate action + undo toast for reversible changes vs. structured approval gate before external/irreversible side effects, in-card `‹ n/m ›` response version switching, and a floating selection toolbar near highlighted text.',
  '- Accessibility: visible focus states, labels, hit targets ≥40px (keep icons crisp visually while expanding the clickable box), semantic structure.',
  '- States: design empty (icon + one-line explanation + clear starting CTA), loading (layout-matched skeleton over bare spinners), inline field validation (error directly under the offending field), error/recovery, hover, and disabled states — not just the happy path.'
]

/** Direct HTML tools do not pass through the reserved-page policy. */
export const DESIGN_REFLOW_RULE =
  'For HTML UI use content-based breakpoints: reflow before real labels, values or actions collide. Use @media for page layout; for reusable UI set `container-type: inline-size` on a wrapper and style its children with @container. Keep actions usable without hover.'

/**
 * HTML artifacts live inside resizable canvas frames/webviews. This is stricter
 * than normal responsive design: the frame may be dragged to arbitrary sizes
 * after generation, so the document must react to container/viewport resize.
 */
export const DESIGN_RESIZE_RESPONSIVE_LINES: readonly string[] = [
  'Resize-adaptive HTML contract (mandatory for every final HTML artifact):',
  '- Treat the canvas frame/webview as a live, resizable viewport. The design must adapt when the frame is resized after generation, not only at first load.',
  '- Include `<meta name="viewport" content="width=device-width, initial-scale=1">` and CSS that lets `html`, `body`, and the top-level app/root fill the frame (`width:100%`, `min-height:100%`, no default body margin).',
  '- Do not lock the page to a fixed desktop canvas: avoid `width`/`min-width` above the frame width, avoid `height:100vh` + `overflow:hidden`, and avoid absolute layouts that cannot reflow.',
  '- Prefer wrapping flex/grid, `minmax()`, `max-width:100%` and `min-width:0` first. For fluid headings and gutters use `clamp()` with a rem term plus vw or cqi; preserve zoom and control sizes.',
  `- ${DESIGN_REFLOW_RULE}`,
  '- Budget minimum useful widths + gaps + padding, not device presets. When space runs out, fold secondary actions or navigation, stack form fields, and turn record rows into labeled cards. Keep comparison tables locally scrollable when needed; preserve order, headers, focus and state.',
  '- For mobile bottom actions allow for safe-area insets and the keyboard; use a scrollable shell with `min-height:100vh; min-height:100dvh`. Gate hover-only enhancements with `(hover: hover) and (pointer: fine)` and retain keyboard access.',
  '- Check mentally at 320px, mobile (~390px), tablet (~768px), desktop (~1280px), arbitrary resized frame sizes, both sides of transitions, narrow panels in wide frames and 200% text zoom: no horizontal scroll at page level, clipped text, overlap or tiny tap targets.'
]

export const SCULTA_AUTHORING = String.raw`For explicit parametric 3D/CAD, 3D printing, booleans, bevels or Sculta (参数化建模、机械零件、打孔、倒角), use the same 3D shell with a sculta string INSTEAD of objects, e.g. {"version":1,"sculta":"units(\"mm\")\nwidth = 80\nplate = box(width,48,8) | bevel(vertical,3,segs=4) | cut(cyl(6,12,segs=48))"}. Sculta 0.5: Z up, centred solids, mm by default; cyl(radius,height); | move(x,y,z); | add(...) or | cut(..., at=[(x,y,z),...]); expose dimensions as separate numeric assignments. All named parts export together; prefix helpers with _. Preserve source on edits. No load/import/include, paths or JS. Escape < as \u003c in JSON. Optional local engine; never download it yourself or claim unverified geometry.`

export const BLENDER_AUTHORING = 'For a Blender render or a 3D presentation (产品渲染、三维效果图), add top-level "blender":{"view":"hero","lighting":"studio","floor":true} beside objects in the same Kun 3D shell. Use 1–128 parts; also supports cone and torus (Y axis), optional per-part metalness and roughness 0–1, box/cylinder bevel 0–0.45 as a fraction of the shortest dimension. Views hero/front/top/left; lighting studio/warm/cool. Keep this data on edits. No scripts, paths, .blend inputs or sculta. Desktop renders locally when displayed, otherwise shows interactive 3D. Never install software or claim a completed render from a board write.'

/**
 * Delivery bar for generated design artifacts. The craft lines say what "good"
 * looks like visually; these lines say what a complete product-design handoff
 * must contain so multi-page generation lands as usable work.
 */
export const DESIGN_DELIVERY_LINES: readonly string[] = [
  'Design delivery checklist (complete before you finish):',
  '- Document title: exported HTML must include a meaningful `<title>` with the product, brand, screen, or offer name; no Untitled/Draft/page-type titles.',
  '- Product intent: make the page goal, primary user action, and secondary escape path obvious without explanatory copy.',
  '- Secondary action path: in the first screen, pair the primary CTA with a clearly different secondary action such as view demo, see work, compare plans, read case study, or contact/schedule.',
  '- Brand identity: for landing, brand, portfolio, pricing, and marketing pages, make the product/brand/person name visible in the first viewport or header, not only generic nav links.',
  '- Brand navigation: for landing, brand, portfolio, pricing, and marketing pages, include a branded header/nav with section links and a primary action.',
  '- Product shell: for app UI, dashboards, admin tools, and workspaces, include real product chrome such as a top bar, sidebar, nav rail, breadcrumbs, search, user/status area, or workspace switcher.',
  '- Product navigation: for app UI, dashboards, admin tools, and workspaces, make navigation labels specific to the domain objects and workflows; no Dashboard / Analytics / Reports-only nav.',
  '- Breadcrumbs and page paths: for app UI and multi-screen prototypes, breadcrumb labels should name product areas, objects, records, or workflow stages; no Home / Dashboard / Details-only trails.',
  '- Data tables: for app UI, dashboards, admin tools, and workspaces, name columns after real domain fields; no Name / Status / Date / Action-only tables.',
  '- Record item titles: repeated queue, list, and card items should name concrete records, customers, tickets, invoices, or workflow tasks; no Item 1 / Task 2 / Record A-only lists.',
  '- Record actions: row, card, and list actions should name the next business task; no View / Details / More-only repeated actions.',
  '- Record discovery: for dense tables and lists, search, filters, sorts, saved views, and pagination should name searched objects or views; no Search / Filter / All statuses-only toolbars.',
  '- KPI cards: for app UI, dashboards, admin tools, and workspaces, metric labels should name business objects and periods; no Revenue / Users / Growth-only scorecards.',
  '- Chart specificity: chart titles, captions, axes, and legends should name the business metric, object, period, and comparison; no Chart / Data / Growth / Series 1-only visuals.',
  '- Visual anchor: for landing, brand, portfolio, pricing, and marketing pages, include a real product preview, image, gallery, or media-led hero visual instead of text-only cards or abstract blob/orb decoration.',
  '- Product preview detail: when using product previews, screenshots, mockups, or media panels, show real media or concrete UI/data details inside the preview; no empty framed placeholder shells or decorative-only SVGs.',
  '- Image semantics: non-decorative images need specific alt text that names the product, person, place, screen, or content shown; no generic "image", "screenshot", "hero image", or "product preview" labels.',
  '- Trust proof: for landing and marketing pages, include concrete customer logos, testimonials, ratings, case-study metrics, press, or security/compliance badges; no Logo 1 / Company A placeholders.',
  '- Proof metrics: avoid generic vanity stats like 99% satisfaction, 10x faster, 1M+ users, or 24/7 support unless they have a customer/source, timeframe, benchmark, or case-study context.',
  '- Testimonial attribution and proof: when using testimonials or customer quotes, include a named person or company, role/source, and concrete outcome context; no vague "amazing product" / "highly recommend" praise without a real workflow, metric, or timeframe.',
  '- Feature anatomy: for landing, brand, product, feature, and marketing pages, include concrete feature/benefit/use-case sections with named capabilities, user outcomes, and product-specific details; no generic Automation / Analytics / Security cards without product objects or workflow detail.',
  '- Portfolio/case-study anatomy: for portfolio and case-study pages, include real project entries with client, role/category, timeline/year, visual, outcome metric, and detail CTA; no Project One / Client A / Case Study placeholders.',
  '- Pricing anatomy: for pricing/plans pages, show distinct plan cards or a comparison table with prices, billing cadence, recommended plan, concrete limits/features/audience differences, and plan-specific actions; no "all core features" filler.',
  '- Pricing CTAs: plan-card actions should reflect the plan or funnel step; no identical Choose plan / Get started buttons repeated across every tier.',
  '- Conversion close: for landing and marketing pages, include a final CTA/footer, FAQ, contact/demo/signup form, calendar/contact route, or next-step section near the end; no generic "Ready to get started?" close without a specific outcome, timeframe, or next deliverable.',
  '- FAQ anatomy: when using FAQ/frequently-asked-questions sections, include multiple concrete question/answer items that address real objections, pricing, migration, support, security, or setup details; no generic "what is this?" questions or "contact us" answers.',
  '- Lead form response: for contact, demo, signup, waitlist, and newsletter forms, include visible loading/submitting, success/confirmation, and error/validation feedback states.',
  '- Form field specificity: for lead, signup, demo, contact, and product forms, use field labels tied to the requested business information; no Name / Email / Message-only forms.',
  '- Feedback messages: toasts, alerts, banners, and inline confirmations should name the object, action result, or recovery step; no Success / Saved / Error-only copy.',
  '- Settings controls: toggles, checkboxes, and radio choices should name the controlled object and effect; no Option 1 / Enable / Notifications-only settings.',
  '- Card/module specificity: repeated feature, pricing, proof, project, and testimonial cards must have distinct titles, data, and outcomes; no copied card bodies.',
  '- Site footer: for landing, brand, portfolio, pricing, and marketing pages, finish with a real footer containing brand/contact details, secondary links, social/legal links, or copyright/support information; no Product / Company / Resources-only footer columns.',
  '- Section specificity: section headings should name the actual product area, workflow, audience, or outcome; avoid stacked generic headings like Features, Benefits, Testimonials, and How it works.',
  '- Workflow steps: steppers, timelines, and process flows should use domain actions or milestones; no Step 1 / Step 2 / Step 3-only labels.',
  '- Tabs and view switchers: use domain-specific view labels for app UI and dashboards; no Overview / Details / Settings-only tab sets.',
  '- Dialog titles: modals, drawers, and confirmation surfaces should name the object, action, or consequence; no Details / Confirmation-only titles.',
  '- First-screen hierarchy: include a specific top-level H1/page title, supporting copy, and a visually dominant primary action before dense secondary content.',
  '- Hero viewport composition: for landing, brand, portfolio, pricing, and marketing pages, avoid full-height heroes that hide the next section; keep a hint of the following content visible in the first viewport.',
  '- Hero/title copy: do not use prompt/meta headings like "marketing site for..." or "pricing page for..."; use the brand/product/person name or a literal offer/category as the H1.',
  '- Prototype coherence: for multi-screen work, include consistent navigation, tabs, breadcrumbs, or page-switching entry points that connect related screens; when several sibling pages exist, expose more than one sibling route instead of linking only a single page.',
  '- Content realism: use plausible domain-specific labels, data, names, prices, dates, and empty-state copy; no lorem ipsum or generic placeholder cards.',
  '- Interaction depth: include hover/focus/disabled states and small UI feedback; no dead `href="#"` links or visual-only buttons — CTAs must navigate, submit, expand, filter, toast, or otherwise visibly respond.',
  '- State coverage: represent happy path plus relevant empty/loading/error/permission/offline states for app surfaces with domain-specific state copy and recovery actions; no generic "No data" or "Something went wrong" panels.',
  '- Responsive polish: cover mobile, tablet, desktop and intermediate widths with no overlap, clipped text, or tiny tap targets.',
  '- Handoff notes: when a DESIGN.md path is provided, record page role, tokens/components used, key states, responsive behavior, and implementation notes.',
  '- 3D SCENE EXCEPTION: Only for explicit Blender renders, 3D presentations, 3D modelling, CAD, 3D furniture or interior design (三维家具、3D 室内装修) or edits to a Kun 3D scene, replace UI/layout/craft rules with the following contract. Write the reserved HTML file, not a flat plan, picture, mock viewer, executable script or CDN code. Do not apply to normal 2D pages or a website about furniture.',
  '- Use this exact shell with inert JSON, replacing the example scene and text: <!doctype html><html data-kun-design-3d="1"><head><meta charset="utf-8"><title>Table</title></head><body><script id="kun-design-3d" type="application/json">{"version":1,"background":"#F4F5F6","objects":[{"name":"Top","shape":"box","size":[1.2,0.04,0.6],"position":[0,0.73,0],"rotation":[0,0,0],"color":"#BB8455"}]}</script><p>Open in Kun Design for the interactive 3D view.</p></body></html>',
  SCULTA_AUTHORING,
  BLENDER_AUTHORING,
  '- For simple scenes use 1–500 box, cylinder (Y axis), or sphere parts. Metres, Y up, XYZ bounding size (positive), XYZ centre position, optional XYZ rotation in degrees, optional name (≤64 chars). Color and optional background are #RRGGBB. No extra fields, model paths or raw < in JSON. Keep version 1. For edits preserve unrelated parts.',
  '- Assemble complete furniture from correctly joined parts (supports, panels, fittings). For interiors use a floor at Y=0, cutaway walls, openings, scaled furnishings and clear circulation. Honour supplied dimensions and state significant assumptions.'
]

export const PROTOTYPE_NAVIGATION_MARKUP_LINES: readonly string[] = [
  'Prototype link markup contract:',
  '- Use `<a href="...">` for navigation items that are semantically links.',
  '- For button-like, card-like, form-submit, or tab-like controls that navigate to another screen, keep the right element and set `data-href="..."` / `data-prototype-href="..."` to the listed prototype href, or `data-prototype-target="Exact Screen Title"` when only the target page title is available; the prototype player intercepts those attributes.',
  '- If a scripted router is necessary, call `history.pushState(...)` / `history.replaceState(...)` or `location.assign` / `location.replace` / `location.href` / `location.hash` with a prototype href or exact screen title; the prototype player intercepts those too.',
  '- For Back / Previous controls that should return to the last prototype screen, call `history.back()` or `history.go(-1)`; the prototype player maps that to its own screen history.',
  '- Prefer native `<a>` / `<button>` elements. If a whole card/tab must be a non-native clickable region, add `role="button"` or `role="tab"`, `tabindex="0"`, and the same `data-prototype-*` target so click and keyboard activation both work in prototype mode.',
  '- Do not rely on text-only mentions, comments, or dead `href="#"` links for cross-screen navigation.'
]
