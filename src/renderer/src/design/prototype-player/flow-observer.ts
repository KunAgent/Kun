import { PROTOTYPE_BACK_HASH_PREFIX, PROTOTYPE_NAV_HASH_PREFIX } from './routing'

// A page is untrusted. Only these fixed action/outcome pairs may cross the
// preview boundary. Never forward labels, input values, URLs or error messages.
export const localActions = ['activate', 'submit', 'change'] as const
export const localOutcomes = ['changed', 'quiet', 'invalid', 'error', 'interrupted'] as const
export type LocalAction = typeof localActions[number]
export type LocalOutcome = typeof localOutcomes[number]

export function readFlowSignal(message: unknown, channel: string): { action: LocalAction; outcome: LocalOutcome } | null {
  if (typeof message !== 'string' || message.length > 128 || !message.startsWith(channel)) return null
  const parts = message.slice(channel.length).split(':')
  const action = localActions.find(key => key === parts[0])
  const outcome = localOutcomes.find(key => key === parts[1])
  return parts.length === 2 && action && outcome ? { action, outcome } : null
}

export function stopFlowObserver(channel: string): string {
  return `window.__kunFlowObserver?.channel === ${JSON.stringify(channel)} && window.__kunFlowObserver.stop()`
}

/** Passive, opt-in observation. The player itself handles cross-screen routes.
 * Never click, submit, read form data, modify the DOM or override page handlers. */
export function installFlowObserver(channel: string, fileUrl: string): string {
  return String.raw`(() => {
    const expected = new URL(${JSON.stringify(fileUrl)});
    if (location.protocol !== expected.protocol || location.host !== expected.host ||
        location.pathname !== expected.pathname || !document.body) return false;
    const channel = ${JSON.stringify(channel)};
    if (window.__kunFlowObserver?.channel === channel) return true;
    window.__kunFlowObserver?.stop?.();
    const controller = new AbortController();
    const listen = (type, fn) => window.addEventListener(type, fn, { capture: true, passive: true, signal: controller.signal });
    const send = console.info.bind(console);
    let action = '', timer = 0, changed = false, startX = 0, startY = 0;
    const observer = new MutationObserver(records => {
      if (records.some(r => {
        const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
        return el && !el.closest('script,style,template,textarea,[contenteditable]') &&
          (el.getClientRects().length > 0 || r.attributeName === 'hidden' || r.attributeName === 'open');
      })) changed = true;
    });
    const finish = outcome => {
      clearTimeout(timer);
      observer.disconnect();
      const previous = action;
      action = '';
      if (previous && outcome) send(channel + previous + ':' + outcome);
    };
    const begin = kind => {
      if (action) finish(changed ? 'changed' : 'interrupted');
      action = kind;
      changed = false;
      startX = scrollX; startY = scrollY;
      observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true,
        attributeFilter: ['open', 'hidden', 'disabled', 'aria-selected', 'aria-pressed', 'aria-expanded',
          'aria-checked', 'aria-busy', 'aria-invalid', 'data-state', 'class'] });
      timer = setTimeout(() => finish(changed || scrollX !== startX || scrollY !== startY ? 'changed' : 'quiet'), 1000);
    };
    listen('click', event => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      const control = event.target.closest('a[href],button,summary,input[type=button],input[type=submit],input[type=reset],[role=button],[role=link],[role=tab],[role=switch],[role=menuitem],[onclick],[data-prototype-href],[data-prototype-target],[data-href],[data-target]');
      if (!control || control.closest('[contenteditable],:disabled,[aria-disabled=true]')) return;
      begin(control.form && control.type === 'submit' ? 'submit' : 'activate');
    });
    listen('keydown', event => {
      if (!event.isTrusted || event.repeat || !['Enter', ' '].includes(event.key)) return;
      if (event.target instanceof Element && event.target.matches('[role=button],[role=tab],[role=link],[role=switch],[role=menuitem]') &&
          !event.target.matches('button,a,input,textarea,select,[contenteditable]')) begin('activate');
    });
    listen('change', event => {
      if (!event.isTrusted || !(event.target instanceof Element) || !event.target.matches('select,input[type=checkbox],input[type=radio]')) return;
      if (!action) begin('change');
      changed = true;
    });
    listen('submit', event => {
      if (!event.isTrusted) return;
      if (!action) begin('submit');
      else action = 'submit';
    });
    listen('invalid', event => {
      if (!event.isTrusted) return;
      if (!action) begin('submit');
      action = 'submit';
      finish('invalid');
    });
    listen('error', event => { if (event.target === window && action) finish('error'); });
    listen('unhandledrejection', () => { if (action) finish('error'); });
    listen('hashchange', () => {
      if (location.hash.startsWith('#${PROTOTYPE_NAV_HASH_PREFIX}') || location.hash.startsWith('#${PROTOTYPE_BACK_HASH_PREFIX}')) finish(null);
    });
    const stop = () => {
      controller.abort();
      finish(null);
      if (window.__kunFlowObserver?.channel === channel) delete window.__kunFlowObserver;
    };
    listen('pagehide', stop);
    window.__kunFlowObserver = { channel, stop };
    return true;
  })()`
}
