// Shared bits for the UI: element builder, API calls, app state, toasts, dialogs, icons.

export const S = {
  data: null, // settings, chats, projects, schedules, plugins, memory
  models: { ok: false, loading: true, models: [], catalog: [], error: '' },
  chat: null,
  live: null, // the assistant message being streamed
  streaming: false,
  approval: null,
  index: { artifacts: new Map(), segments: new Map() },
  panel: null, // { id, version, tab }
  draft: { attachments: [], images: [] },
  pending: { projectId: null, model: null }, // for a chat not created yet
};

const listeners = new Set();
export const onState = (fn) => listeners.add(fn);
export const stateChanged = () => listeners.forEach((fn) => fn());

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'html') el.innerHTML = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== 'list' && key !== 'form') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

/** Replace an element's children, skipping the nulls that conditional rendering leaves behind. */
export function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== ''));
}

export async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error('Hearth is not running. Start it again with "npm start".');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export async function refreshState() {
  S.data = await api('GET', '/api/state');
  stateChanged();
  return S.data;
}

export async function refreshModels() {
  S.models = { ...S.models, loading: true };
  try {
    S.models = { ...(await api('GET', '/api/models')), loading: false };
  } catch (err) {
    S.models = { ok: false, loading: false, models: [], catalog: [], error: err.message };
  }
  stateChanged();
}

export function currentModel(chat = S.chat) {
  const names = S.models.models.map((m) => m.name);
  const wanted = chat?.model || (!chat && S.pending.model) || S.data?.settings.defaultModel;
  if (wanted && (names.includes(wanted) || !names.length)) return wanted;
  return wanted || (S.models.models.find((m) => !m.hidden) || S.models.models[0])?.name || '';
}
export const modelInfo = (name) => S.models.models.find((m) => m.name === name);

export function toast(message, kind = 'info') {
  const el = h('div', { class: `toast ${kind}`, text: message });
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 7000 : 3500);
}

/** Run an action and show its failure, if any, as a toast. */
export async function attempt(fn) {
  try {
    return await fn();
  } catch (err) {
    toast(err.message || String(err), 'error');
    return undefined;
  }
}

export function dialog({ title, body, actions = [], wide = false }) {
  const dlg = h('dialog', { class: `dialog${wide ? ' wide' : ''}` });
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  dlg.append(
    h('form', { method: 'dialog', onsubmit: (e) => e.preventDefault() },
      h('header', {}, h('h2', { text: title }), h('button', { type: 'button', class: 'icon-btn', title: 'Close', html: icons.close, onclick: close })),
      h('div', { class: 'dialog-body' }, body),
      h('footer', {},
        actions.map((a) =>
          h('button', {
            type: 'button',
            class: `btn ${a.primary ? 'primary' : ''} ${a.danger ? 'danger' : ''}`,
            text: a.label,
            onclick: async () => {
              const result = a.run ? await attempt(a.run) : true;
              if (result !== false && result !== undefined) close();
            },
          }),
        ),
      ),
    ),
  );
  dlg.addEventListener('cancel', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return { close, el: dlg };
}

export function confirmDialog(title, message, label, run) {
  dialog({ title, body: h('p', { text: message }), actions: [{ label: 'Cancel', run: () => true }, { label, danger: true, run: async () => ((await run()), true) }] });
}

export const field = (label, control, hint) => h('label', { class: 'field' }, h('span', { class: 'field-label', text: label }), control, hint ? h('span', { class: 'hint', text: hint }) : null);

export function timeAgo(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const bytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(1)} GB`);

export async function copyText(text, done = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast('Could not copy', 'error');
  }
}

const svg = (d, extra = '') => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${d}</svg>`;
export const icons = {
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  chat: svg('<path d="M21 12a8 8 0 0 1-11.600 7.100L4 20l1-4.600A8 8 0 1 1 21 12z"/>'),
  folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2.500h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  plug: svg('<path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.100-1.300l2-1.500-2-3.400-2.300 1a7 7 0 0 0-2.200-1.300L14 3h-4l-.400 2.500a7 7 0 0 0-2.200 1.300l-2.300-1-2 3.400 2 1.500a7 7 0 0 0 0 2.600l-2 1.500 2 3.400 2.300-1a7 7 0 0 0 2.200 1.300L10 21h4l.400-2.500a7 7 0 0 0 2.200-1.300l2.300 1 2-3.400-2-1.500A7 7 0 0 0 19 12z"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  send: svg('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  stop: svg('<rect x="7" y="7" width="10" height="10" rx="1.500" fill="currentColor"/>'),
  clip: svg('<path d="M20 11.500l-8 8a5 5 0 0 1-7-7l8.500-8.500a3.500 3.500 0 0 1 5 5L10 17.500a2 2 0 0 1-3-3L14.500 7"/>'),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>'),
  retry: svg('<path d="M4 12a8 8 0 0 1 14-5.300L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.300L4 15M4 20v-5h5"/>'),
  download: svg('<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>'),
  trash: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16zM13.500 6.500l4 4"/>'),
  code: svg('<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.500 5l-3 14"/>'),
  doc: svg('<path d="M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5"/>'),
  image: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.500"/><path d="M4 18l5-5 4 4 3-3 4 4"/>'),
  page: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>'),
  play: svg('<path d="M7 5l12 7-12 7z" fill="currentColor"/>'),
  tool: svg('<path d="M14.500 6a4 4 0 0 0-5.300 5.300L4 16.500 7.500 20l5.200-5.200A4 4 0 0 0 18 9.500l-2.500 2.500-3-3z"/>'),
  chevron: svg('<path d="M7 10l5 5 5-5"/>'),
  check: svg('<path d="M5 12.500l4.500 4.500L19 7.500"/>'),
  menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
};
