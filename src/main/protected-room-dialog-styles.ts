/** The consent document is isolated from workbench styles and external assets. */
export const protectedRoomDialogStyles = `
:root {
  color-scheme: light;
  --card:#fff; --fill:#f7f9fc; --fg:#20242d; --muted:#5f6878; --line:#e5e9f0;
  --button:#fff; --border:#dce1e8; --hover:#eef2f7; --ring:#3184e9;
  --ds-control:#096bdc; --on:#fff; --blue:#1169c8; --soft:#eaf3ff;
  --danger:#c92a2a; --danger-bg:#fff0ef; --danger-on:white;
  --amber:#7b490c; --warning:#fff7e9; --warning-line:#f6dfb7;
}
[data-theme="dark"] {
  color-scheme:dark;
  --card:#202020; --fill:#292a2c; --fg:#f7f8fa; --muted:#b6bac2; --line:#3a3b3e;
  --button:#303133; --border:#505156; --hover:#3e4044; --ring:#74b4ff;
  --ds-control:#74b4ff; --on:#071f3e; --blue:#86bfff; --soft:#213550;
  --danger:#ff8981; --danger-bg:#462928; --danger-on:#38100e;
  --amber:#ffd193; --warning:#392e20; --warning-line:#644a26;
}
* { box-sizing:border-box; }
[hidden] { display:none!important; }
html,body { margin:0; height:100%; overflow:hidden; }
body { color:var(--fg); font:14px/1.5 -apple-system,BlinkMacSystemFont,'PingFang SC','Segoe UI',sans-serif; -webkit-font-smoothing:antialiased; overflow-wrap:anywhere; }
main { --pad:26px; height:100%; display:flex; flex-direction:column; background:var(--card); border:1px solid var(--line); border-radius:22px; overflow:hidden; }
svg { width:18px; height:18px; flex:none; }
p, h1, h2, pre, dl, dd { margin:0; }
button { cursor:pointer; color:inherit; font:inherit; border:none; background:none; transition:background 140ms,filter 140ms; }
:focus-visible { outline:2px solid var(--ring); outline-offset:2px; }
header:focus-visible,.content-scroll:focus-visible,pre:focus-visible,summary:focus-visible { outline-offset:-3px; }
.bar,#brand,header,.actions,summary,.description,.workspace,.scope-note,#grants div { display:flex; align-items:center; }
.bar { flex:none; min-height:50px; gap:10px; padding:12px calc(var(--pad) - 5px) 4px var(--pad); color:var(--muted); font-size:13px; user-select:none; -webkit-app-region:drag; }
#brand { gap:7px; font-weight:620; color:var(--fg); border-right:1px solid var(--border); padding-right:10px; line-height:14px; }
#brand svg { width:17px; height:17px; color:var(--muted); }
#close { margin-left:auto; width:30px; height:30px; border-radius:9px; display:grid; place-items:center; -webkit-app-region:no-drag; }
header { align-items:safe center; flex:0 1 auto; min-height:0; gap:15px; padding:14px var(--pad) 20px; max-height: 40%; overflow-y: auto; }
.heading-icon { width:44px; height:44px; flex:none; display:grid; place-items:center; background:var(--soft); color:var(--blue); border-radius:13px; }
.heading-icon svg { width:24px; height:24px; }
.heading-icon:has(.art),[data-kind="mcp"] .heading-icon { width:56px; height:56px; border-radius:15px; }
.heading-icon .art { fill:none; stroke-linecap:round; stroke-linejoin:round; width:100%; height:100%; border-radius:inherit; overflow:hidden; }
[data-emphasis="permissions"] .heading-icon { background:var(--warning); color:var(--amber); }
[data-danger="true"] .heading-icon { background:var(--danger-bg); color:var(--danger); }
.heading-copy { min-width:0; }
h1 { font-size:21px; font-weight:650; line-height:1.4; letter-spacing:-.35px; white-space:pre-wrap; }
.subtitle,.scope-note,.description,.workspace { font-size:13px; line-height:21px; color:var(--muted); white-space:pre-wrap; }
.subtitle { margin-top:4px; }
.content-scroll { flex:1; min-height:0; overflow:auto; padding:0 var(--pad) 22px; }
.content-scroll > :not([hidden]) ~ :not([hidden]) { margin-top:15px; }
.description,.workspace,.scope-note { align-items:flex-start; gap:9px; }
.description svg,.workspace svg,.scope-note svg { margin-top:2px; color:var(--blue); width:16px; height:16px; }
.description:not(.warn) svg,.description strong:empty { display:none; }
.description strong { display:block; margin-bottom:4px; font-size:14px; }
.warn,#grants b { background:var(--warning); border:1px solid var(--warning-line); color:var(--amber); }
.warn { border-radius:14px; padding:13px 15px; }
.warn svg,.emphasis,[data-emphasis="permissions"] .change-after { color:var(--amber); font-weight:600; }
.workspace h2 { font:inherit; }
.sheet { border-radius:14px; background:var(--fill); border:1px solid var(--line); }
.sheet:not(:has(> :not([hidden]))) { display:none; }
.section-label { padding:14px 17px 0; font-size:13px; font-weight:600; }
code,pre,.workspace p,[data-kind="mcp"] dd { font:12.5px/1.65 'SFMono-Regular',Menlo,Consolas,monospace; white-space:pre-wrap; unicode-bidi:plaintext; }
pre { padding:13px 17px; }
#facts { display:grid; grid-template-columns:fit-content(35%) minmax(0,1fr); gap:12px 16px; padding:16px 18px; }
dt { color:var(--muted); font-size:13px; }
dd { white-space:pre-wrap; unicode-bidi:plaintext; }
#facts.import-list { grid-template-columns:minmax(0,1fr) fit-content(36%); grid-auto-flow:dense; }
.import-list dt { grid-column:2; align-self:center; }
.import-list dd { grid-column:1; font-weight:550; font-size:12px; color:var(--muted); }
.import-list dd::first-line { font-size:14px; color:var(--fg); }
#files small { float:right; color:var(--amber); margin-left:10px; }
#files small::before { content:'•'; margin-right:5px; }
[data-kind="file"][data-danger="true"] .scope-note, [data-kind="file"][data-danger="true"] .scope-note svg { color:var(--danger); }
#grants,#files,#comparison { padding:15px 17px; }
#grants,#comparison,#files>div+div { border-top:1px solid var(--line); }
#grants div { gap:8px; flex-wrap:wrap; margin-top:10px; }
#grants b { padding:1px 6px; font-size:12px; border-radius:5px; }
#grants code { margin-left:auto; }
#files>div+div { margin-top:11px; padding-top:11px; }
#files code { display:block; margin-top:3px; user-select:all; }
#comparison { display:grid; grid-template-columns:1fr 18px 1fr; gap:10px; align-items:center; font-size:12px; }
#before { background:var(--danger-bg); }
#after { background:var(--soft); }
#comparison p { padding:6px 9px; border-radius:7px; margin-top:5px; color:var(--fg); font-size:14px; white-space:pre-wrap; }
#comparison,#files code,#grants code,.change-before,.change-label,summary { color:var(--muted); }
.changes { display:grid; grid-template-columns:fit-content(28%) 1fr auto 1fr; padding:14px 17px; gap:9px; font-size:13px; }
.change { display:contents; }
.change-after { font-weight:600; }
.sheet > :not([hidden]) ~ details { border-top:1px solid var(--line); }
summary { list-style:none; cursor:pointer; padding:12px 17px; font-size:13px; gap:8px; border-radius:12px; }
summary::-webkit-details-marker { display:none; }
summary:hover,details[open] summary { color:var(--blue); }
summary svg { width:16px; height:16px; }
.chevron { margin-left:auto; transition:transform 140ms; }
details[open] .chevron { transform:rotate(180deg); }
#details-body { padding-top:0; font-size:12px; }
[data-prose="true"] .sheet { border:0; background:none; }
[data-prose="true"] pre { padding:0 0 0 59px; font-family:inherit; line-height:23px; font-size:14px; color:var(--muted); }
[data-prose="true"] header { padding-bottom:8px; }
footer { flex: none; padding:16px var(--pad) 20px; border-top:1px solid var(--line); }
.actions { justify-content:flex-end; flex-wrap:wrap; gap:10px; }
.actions button,#status { min-height:38px; min-width:80px; max-width:100%; border:1px solid var(--border); border-radius:11px; padding:7px 18px; background:var(--button); font-weight:550; box-shadow:0 1px 2px #1723380a; }
button:not(:disabled):hover { background:var(--hover); }
button.primary { border-color: transparent; background: var(--ds-control); color:var(--on); min-width:92px; box-shadow:0 2px 4px #086bdd20,inset 0 1px #ffffff17; }
button.primary:not(:disabled):hover { background:var(--ds-control); filter:brightness(.91); }
[data-danger="true"] { --ds-control:var(--danger); --on:var(--danger-on); }
#discard { margin-right:auto; padding-inline:9px; border-color:transparent; background:none; box-shadow:none; color:var(--danger); }
#discard:hover { background:var(--danger-bg); }
button:disabled { opacity:.48; cursor:default; }
#status { background:var(--soft); color:var(--blue); font-size:13px; display:flex; align-items:center; justify-content:center; gap:7px; }
#status:before { content:''; width:12px; height:12px; border-radius:50%; border:2px solid currentColor; border-right-color:transparent; animation:turn 1s linear infinite; }
@keyframes turn { to { transform:rotate(360deg); } }
@media(max-width:440px) {
  main { --pad:18px; }
  header { gap:12px; }
  h1 { font-size:18px; }
  .heading-icon:has(.art),[data-kind="mcp"] .heading-icon { width:44px; height:44px; }
  #facts { padding:14px; gap:9px; }
  [data-kind="mcp"] #facts { grid-template-columns:1fr; }
  #comparison { grid-template-columns:1fr; }
  #comparison svg { transform:rotate(90deg); }
  #grants code { flex-basis:100%; }
  .actions button,#status { flex:1 1 auto; padding-inline:10px; }
  .change-label { grid-column:1/-1; }
  .changes { grid-template-columns:1fr auto 1fr; }
}
@media(max-width:385px) {
  #facts:not(.import-list) { grid-template-columns:1fr; gap:3px; }
  dd+dt { margin-top:6px; }
  #discard { flex-basis:100%; text-align:left; }
  [data-prose="true"] pre { padding:0; }
}
@media(max-height:215px) {
  header { padding-block:6px 10px; }
  footer { padding-block:10px; }
  .bar { padding-top:4px; min-height:38px; }
  .content-scroll { padding-bottom:12px; }
}
@media(prefers-reduced-motion:reduce) { *,*::before { transition:none!important; animation:none!important; } }
`
