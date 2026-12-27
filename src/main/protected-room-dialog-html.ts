import { dialogArt } from './protected-dialog-art'
import { protectedRoomDialogStyles } from './protected-room-dialog-styles'

export type ProtectedRoomDialogContent = {
  title: string
  subtitle: string
  body: string
  workspace?: string
  workspaceLabel: string
  footnote: string
  cancelLabel: string
  confirmLabel: string
  dark: boolean
  width?: 460 | 520 | 560
  section?: string
  danger?: boolean
  warning?: string
  discardLabel?: string
  artwork?: 'theme' | 'worker' | 'panel' | 'import'
  prose?: boolean
  comparison?: { before: string; after: string }
  grants?: { label: string; items: Array<{ name: string; id: string; added: boolean }> }
  files?: string[]
  accent?: boolean
  kind?: 'delete' | 'key' | 'message' | 'command' | 'file' | 'network' | 'mcp' | 'external-effect' | 'unknown' | 'permissions' | 'package'
  /** Main-authored labels. Values, including third-party metadata, are always plain text. */
  facts?: ReadonlyArray<{ label: string; value: string; emphasis?: boolean }>
  description?: string
  bodyLabel?: string
  details?: string
  detailsLabel?: string
  language?: 'zh' | 'en'
  variant?: 'confirmation' | 'notice'
  /** Shown as before/after rows in place of the plain body text. */
  changes?: ReadonlyArray<{ label: string; before: string; after: string }>
}

const ACTION_ICON_PATHS = {
  delete: '<path d="M3 6h18M9 6V3h6v3M5 6l1 14h12l1-14M10 10v6m4-6v6"/>',
  key: '<path d="M14.3 14A6 6 0 1 0 10 9.7L2.6 17v4.4H7V19h3v-2.5h2Z"/><circle cx="16.7" cy="7.3" r="1.1"/>',
  message: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18M7 13h10m-10 3h6"/>',
  command: '<path d="m5 7 5 5-5 5M13 17h6"/>',
  package: '<path d="m12 2 9 5v10l-9 5-9-5V7Zm0 20V12m9-5-9 5-9-5m4.5-2.5 9 5"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  network: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a18 18 0 0 1 0 18 18 18 0 0 1 0-18Z"/>',
  mcp: '<path d="M12 8V3M8 12H3M16 12h5M12 16v5"/><rect x="8" y="8" width="8" height="8" rx="2"/>',
  'external-effect': '<path d="M14 3h7v7M10 14 21 3M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/>',
  permissions: '<path d="M4 7h6M14 7h6M4 17h2M10 17h10"/><circle cx="12" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  unknown: '<path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="M12 8v5M12 16h.01"/>'
} as const

function svg(paths: string, className = ''): string {
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
}

function safeScriptValue(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

export function protectedRoomDialogHtml(content: ProtectedRoomDialogContent, nonce: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(nonce)) throw new Error('Invalid protected dialog nonce')
  const language = content.language ?? (/[\u3400-\u9fff]/.test(content.cancelLabel) ? 'zh' : 'en')
  const kind = content.kind && Object.hasOwn(ACTION_ICON_PATHS, content.kind) ? content.kind : 'unknown'
  const labels = language === 'zh'
    ? { action: '操作详情', moreInformation: '更多信息', waiting: '正在处理…' }
    : { action: 'Action details', moreInformation: 'More information', waiting: 'Processing…' }
  const zh = language === 'zh'
  const section = content.section || (content.variant === 'notice' ? zh ? '通知' : 'Notice'
    : content.variant ? zh ? '操作确认' : 'Confirmation' : zh ? '操作授权' : 'Authorization')
  const artwork = content.artwork && Object.hasOwn(dialogArt, content.artwork) ? dialogArt[content.artwork] : ''
  const payload = safeScriptValue({ ...content, ...labels, section,
    bodyLabel: content.bodyLabel || labels.action, detailsLabel: content.detailsLabel || labels.moreInformation })
  const folderIcon = svg('<path d="M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2Z"/>')
  const infoIcon = svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>')
  return `<!doctype html><html lang="${language}" data-theme="${content.dark ? 'dark' : 'light'}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'">
<style nonce="${nonce}">${protectedRoomDialogStyles}</style></head>
<body><main role="${content.danger ? 'alertdialog' : 'dialog'}" aria-modal="true" aria-labelledby="title" aria-describedby="subtitle description body note" data-protected-confirmation data-kind="${kind}" data-danger="${!!content.danger}" data-prose="${!!content.prose}" data-emphasis="${kind === 'permissions' && content.accent ? 'permissions' : 'none'}">
<div class="bar"><span id="brand">${svg(ACTION_ICON_PATHS[kind])}Kun</span><span id="section"></span>
  <button type="button" id="close" tabindex="-1" aria-label="${zh ? '关闭' : 'Close'}">${svg('<path d="m6 6 12 12M6 18 18 6"/>')}</button>
</div>
<header id="dialog-header"><div class="heading-icon" aria-hidden="true">${artwork || svg(ACTION_ICON_PATHS[kind])}</div>
  <div class="heading-copy"><h1 id="title"></h1><p id="subtitle" class="subtitle"></p></div>
</header>
<div class="content-scroll">
  <div id="description" class="description">${svg(ACTION_ICON_PATHS.unknown)}<div><strong id="warning"></strong><span id="explanation"></span></div></div>
  <section class="workspace" id="workspace" aria-labelledby="workspace-label">${folderIcon}<div><h2 id="workspace-label"></h2><p id="workspace-value"></p></div></section>
  <div class="sheet">
    <section id="action-card" aria-labelledby="body-label">
      <div class="section-label" id="body-label"></div><pre id="body" tabindex="0" aria-labelledby="body-label"></pre>
      <dl id="facts" aria-labelledby="body-label" hidden></dl><div id="grants" hidden></div>
      <div id="changes" class="changes" role="list" aria-labelledby="body-label" hidden></div>
    </section>
    <div id="files" hidden></div>
    <div id="comparison" hidden><div>${zh ? '覆盖前 · 磁盘版本' : 'Before · On disk'}<p id="before"></p></div>
      ${svg('<path d="M3 12h18m-7-7 7 7-7 7"/>')}<div>${zh ? '覆盖后 · 当前草稿' : 'After · Draft'}<p id="after"></p></div></div>
    <details id="details"><summary>${svg(ACTION_ICON_PATHS.unknown)}<span id="details-label"></span>${svg('<path d="m6 9 6 6 6-6"/>', 'chevron')}</summary><pre id="details-body" tabindex="0" aria-labelledby="details-label"></pre></details>
  </div>
  <div class="scope-note">${infoIcon}<p id="note"></p></div>
</div>
<footer><div class="actions"><button id="discard" type="button" hidden></button><button id="cancel" type="button" data-approval-cancel></button><button id="confirm" class="primary" type="button" data-approval-confirm></button><span id="status" role="status" aria-live="polite" hidden></span></div></footer>
</main>
<script nonce="${nonce}">(() => {
  const data = ${payload};
  const requestNonce = ${safeScriptValue(nonce)};
  const byId = (id) => document.getElementById(id);
  document.title = 'Kun · ' + data.title;
  for (const [id, value] of Object.entries({ title: data.title, subtitle: data.subtitle, body: data.body,
    section: data.section, warning: data.warning || '', explanation: data.description || '', note: data.footnote, cancel: data.cancelLabel, confirm: data.confirmLabel,
    'body-label': data.bodyLabel, 'workspace-label': data.workspaceLabel, 'workspace-value': data.workspace || '',
    'details-label': data.detailsLabel, 'details-body': data.details || '' })) byId(id).textContent = value;
  byId('description').hidden = !data.description;
  byId('description').classList.toggle('warn', !!data.warning);
  byId('discard').hidden = !data.discardLabel;
  byId('discard').textContent = data.discardLabel || '';
  byId('body-label').hidden = data.prose || !!data.artwork || (data.variant === 'notice' && data.kind === 'file');
  const element = (tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  };
  for (const path of data.files || []) {
    const split = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\\\')) + 1;
    const row = element('div', '');
    if (data.discardLabel) row.append(element('small', data.language === 'zh' ? '未保存' : 'Unsaved'));
    row.append(element('b', path.slice(split)), element('code', path.slice(0, split)));
    byId('files').append(row);
    byId('files').hidden = false;
  }
  if (data.comparison) {
    byId('comparison').hidden = false;
    for (const field of ['before', 'after']) byId(field).textContent = data.comparison[field];
  }
  if (data.grants) {
    const grants = byId('grants');
    grants.hidden = false;
    grants.append(element('strong', data.grants.label + ' (' + data.grants.items.length + ')'));
    for (const item of data.grants.items) {
      const row = element('div', '');
      row.append(element('span', item.name));
      if (item.added) row.append(element('b', data.language === 'zh' ? '新增' : 'New'));
      row.append(element('code', item.id));
      grants.append(row);
    }
  }
  const facts = data.facts || [];
  const changes = data.changes || [];
  byId('facts').classList.toggle('import-list', data.artwork === 'import');
  if (data.artwork === 'import' && data.details) byId('details').open = true;
  byId('action-card').hidden = !data.body && !facts.length && !changes.length && !data.grants;
  byId('facts').hidden = !facts.length;
  for (const fact of facts) {
    const label = document.createElement('dt'), value = document.createElement('dd');
    label.textContent = fact.label;
    value.textContent = fact.value;
    if (data.artwork === 'import') label.classList.toggle('emphasis', !!fact.emphasis);
    if (fact.emphasis) value.className = 'emphasis';
    byId('facts').append(label, value);
  }
  byId('subtitle').hidden = !data.subtitle;
  byId('workspace').hidden = !data.workspace;
  byId('details').hidden = !data.details;
  // The subtitle already names Kun on app-level prompts; one mark is enough.
  byId('brand').hidden = /^Kun( |$)/.test(data.subtitle || '');
  for (const change of changes) {
    const row = document.createElement('div');
    row.className = 'change';
    row.setAttribute('role', 'listitem');
    for (const [part, value] of [['label', change.label], ['before', change.before], ['arrow', '→'], ['after', change.after]]) {
      const cell = document.createElement('span');
      cell.className = 'change-' + part;
      if (part === 'arrow') cell.setAttribute('aria-hidden', 'true');
      cell.textContent = String(value);
      row.append(cell);
    }
    byId('changes').append(row);
  }
  byId('changes').hidden = changes.length === 0;
  byId('body').hidden = !data.body || changes.length > 0 || facts.length > 0;
  document.querySelector('.scope-note').hidden = !data.footnote;
  byId('cancel').hidden = data.variant === 'notice';
  const syncOverflow = () => {
    for (const region of document.querySelectorAll('#dialog-header, .content-scroll')) {
      region.tabIndex = region.scrollHeight > region.clientHeight ? 0 : -1;
    }
  };
  syncOverflow();
  window.addEventListener('resize', syncOverflow);
  const details = byId('details');
  details.addEventListener('toggle', () => {
    if (!details.isConnected) return;
    syncOverflow();
    if (details.open && document.activeElement === details.querySelector('summary')) details.scrollIntoView?.({ block: 'nearest' });
  });
  window.requestAnimationFrame(syncOverflow);
  let submitted = false;
  const decide = (value) => {
    if (submitted) return;
    submitted = true;
    for (const button of document.querySelectorAll('button')) button.disabled = true;
    document.querySelector('main').setAttribute('aria-busy', 'true');
    byId('confirm').hidden = true;
    byId('status').hidden = false;
    byId('status').textContent = data.waiting;
    window.kunProtectedRoom.confirm(value, requestNonce);
  };
  byId('close').onclick = (event) => { if (event.isTrusted) decide(false); };
  byId('discard').onclick = (event) => { if (event.isTrusted && data.discardLabel) decide('discard'); };
  byId('cancel').onclick = (event) => { if (event.isTrusted) decide(false); };
  byId('confirm').onclick = (event) => { if (event.isTrusted) decide(true); };
  document.addEventListener('keydown', (event) => {
    if (!event.isTrusted) return;
    if (event.key === 'Escape') { event.preventDefault(); decide(false); return; }
    if (event.key !== 'Tab') return;
    const stops = Array.from(document.querySelectorAll('button:not(:disabled):not([tabindex="-1"]), summary, [tabindex="0"]')).filter((element) => {
      if (element.closest('[hidden]')) return false;
      const details = element.closest('details');
      return !details || details.open || element.tagName === 'SUMMARY';
    });
    if (!stops.length) { event.preventDefault(); return; }
    const first = stops[0], last = stops[stops.length - 1];
    if (event.shiftKey && (document.activeElement === first || !stops.includes(document.activeElement))) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !stops.includes(document.activeElement))) {
      event.preventDefault(); first.focus();
    }
  });
  byId(data.variant === 'notice' ? 'confirm' : 'cancel').focus();
})();</script></body></html>`
}
