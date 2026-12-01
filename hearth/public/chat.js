// The conversation view: thread, composer, streaming, tool approvals.
import { S, h, fill, api, icons, toast, attempt, refreshState, currentModel, modelInfo, copyText, confirmDialog, stateChanged } from './ui.js';
import { indexArtifacts } from '/shared/artifacts.js';
import { renderMarkdown } from './markdown.js';
import { openPanel, renderPanel, updatePanelLive, kindIcon, kindLabel, closePanel } from './panel.js';

const MAX_ATTACH_CHARS = 400_000;
const SUGGESTIONS = [
  'Build a pomodoro timer as a web page',
  'Draw an SVG logo of a lighthouse at dusk',
  'Write a packing checklist for a weekend hike',
  'Explain how DNS works, step by step',
];

let frame = 0;
let seenLiveArtifacts = new Set();

function reindex() {
  const messages = S.chat ? (S.live ? [...S.chat.messages, S.live] : S.chat.messages) : [];
  S.index = indexArtifacts(messages, { streamingId: S.live?.id });
}

// ---------- rendering

function artifactCard(seg) {
  return h('button', { class: `artifact-card${S.panel?.id === seg.id && S.panel?.version === seg.version ? ' active' : ''}`, type: 'button', onclick: () => openPanel(seg.id, seg.version) },
    h('span', { class: 'kind-icon', html: kindIcon(seg.kind) }),
    h('span', { class: 'artifact-meta' }, h('strong', { text: seg.title }), h('small', { text: seg.complete ? `${kindLabel(seg)}${seg.version > 1 ? ` · version ${seg.version}` : ''}` : 'Writing…' })),
    seg.complete ? h('span', { class: 'open-hint', text: 'Open' }) : h('span', { class: 'spinner' }),
  );
}

function toolCallEl(call) {
  return h('details', { class: 'tool-call' },
    h('summary', {}, h('span', { class: 'kind-icon', html: icons.tool }), h('span', {}, 'Used ', h('strong', { text: call.name.replace(/__/g, ' › ') }))),
    h('pre', { text: JSON.stringify(call.arguments, null, 2) }),
  );
}

function messageEl(msg, isLast) {
  if (msg.role === 'user') {
    return h('div', { class: 'msg user', dataset: { id: msg.id } },
      msg.scheduled ? h('div', { class: 'badge', html: `${icons.clock} Scheduled prompt` }) : null,
      msg.images?.length ? h('div', { class: 'thumbs' }, msg.images.map((b64) => h('img', { src: `data:image/*;base64,${b64}`, alt: 'Attached image' }))) : null,
      msg.attachments?.length ? h('div', { class: 'chips' }, msg.attachments.map((a) => h('span', { class: 'chip', html: `${icons.doc}<span></span>` }, a.name))) : null,
      msg.content ? h('div', { class: 'bubble', text: msg.content }) : null,
    );
  }
  if (msg.role === 'tool') {
    return h('details', { class: `tool-result${msg.isError ? ' error' : ''}`, dataset: { id: msg.id } },
      h('summary', { text: `${msg.isError ? 'Tool problem' : 'Result'} · ${msg.toolName.replace(/__/g, ' › ')}` }),
      h('pre', { text: msg.content }),
    );
  }
  const live = S.live?.id === msg.id;
  const segs = S.index.segments.get(msg.id) || [];
  const body = h('div', { class: 'body prose' },
    segs.map((seg) => (seg.type === 'artifact' ? artifactCard(seg) : h('div', { html: renderMarkdown(seg.text) }))),
  );
  const empty = !segs.length && !msg.toolCalls?.length && !msg.error;
  return h('div', { class: `msg assistant${live ? ' live' : ''}`, dataset: { id: msg.id } },
    msg.thinking ? h('details', { class: 'thinking', open: live && !msg.content }, h('summary', { text: live && !msg.content ? 'Thinking…' : 'Thought process' }), h('div', { class: 'thinking-text', text: msg.thinking })) : null,
    body,
    live && !msg.content && !msg.thinking ? h('div', { class: 'typing' }, h('span'), h('span'), h('span')) : null,
    !live && empty ? h('p', { class: 'muted', text: msg.stopped ? 'Stopped.' : 'The model returned nothing.' }) : null,
    msg.toolCalls?.map(toolCallEl),
    msg.error ? h('div', { class: 'error-box' }, h('strong', { text: 'Something went wrong' }), h('p', { text: msg.error })) : null,
    !live && msg.stats?.reason === 'length' ? h('p', { class: 'muted small', text: 'The reply was cut off because it reached the length limit. Ask it to continue, or raise the context size in Settings.' }) : null,
    !live ? h('div', { class: 'msg-foot' },
      msg.content ? h('button', { class: 'icon-btn', title: 'Copy', html: icons.copy, onclick: () => copyText(msg.content) }) : null,
      isLast && !S.streaming ? h('button', { class: 'icon-btn', title: 'Try again', html: icons.retry, onclick: regenerate }) : null,
      msg.stats?.tokensPerSecond ? h('span', { class: 'stat', text: `${modelInfo(msg.model)?.label || msg.model || ''} · ${msg.stats.tokensPerSecond} tokens/s` }) : null,
    ) : null,
  );
}

function approvalEl(a) {
  const answer = (allow, always) => attempt(() => api('POST', `/api/chats/${S.chat.id}/approvals/${a.approvalId}`, { allow, always }));
  return h('div', { class: 'approval' },
    h('div', { class: 'approval-head' }, h('span', { class: 'kind-icon', html: icons.plug }), h('div', {}, h('strong', { text: `${a.plugin} wants to use “${a.tool}”` }), a.description ? h('small', { text: a.description.slice(0, 200) }) : null)),
    h('pre', { text: JSON.stringify(a.arguments, null, 2) }),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', text: 'Allow once', onclick: () => answer(true, false) }),
      h('button', { class: 'btn', text: 'Always allow', onclick: () => answer(true, true) }),
      h('button', { class: 'btn', text: 'Deny', onclick: () => answer(false, false) }),
    ),
  );
}

function nearBottom(scroller) {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
}

function renderThread({ stick = false } = {}) {
  const thread = document.getElementById('thread');
  if (!thread) return;
  const scroller = thread.parentElement;
  const pinned = stick || nearBottom(scroller);
  reindex();
  const messages = S.live ? [...S.chat.messages, S.live] : S.chat.messages;
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  fill(thread, 
    ...messages.map((m) => messageEl(m, m === lastAssistant)),
    S.approval ? approvalEl(S.approval) : '',
    S.streaming && !S.live && !S.approval ? h('div', { class: 'msg assistant' }, h('div', { class: 'typing' }, h('span'), h('span'), h('span'))) : '',
  );
  if (pinned) scroller.scrollTop = scroller.scrollHeight;
}

function renderLive() {
  frame = 0;
  const thread = document.getElementById('thread');
  if (!thread || !S.live) return;
  reindex();
  const scroller = thread.parentElement;
  const pinned = nearBottom(scroller);
  const old = thread.querySelector(`[data-id="${S.live.id}"]`);
  const wasOpen = old?.querySelector('.thinking')?.open;
  const fresh = messageEl(S.live, false);
  if (wasOpen !== undefined && fresh.querySelector('.thinking') && S.live.content) fresh.querySelector('.thinking').open = false;
  if (old) old.replaceWith(fresh);
  else renderThread();
  if (pinned) scroller.scrollTop = scroller.scrollHeight;

  // Open the panel the moment an artifact starts arriving.
  for (const seg of S.index.segments.get(S.live.id) || []) {
    if (seg.type !== 'artifact' || seenLiveArtifacts.has(seg.id)) continue;
    seenLiveArtifacts.add(seg.id);
    openPanel(seg.id, seg.version, 'code');
  }
  if (S.panel) updatePanelLive();
}

// ---------- composer

const capabilityText = (m) => [m.tier, m.tools ? 'plugins' : '', m.vision ? 'images' : '', m.thinking ? 'thinking' : ''].filter(Boolean).join(' · ');

export function closeModelMenu() {
  document.getElementById('model-menu')?.remove();
  document.removeEventListener('pointerdown', outsideMenu, true);
  document.removeEventListener('keydown', menuKeys, true);
}
function outsideMenu(e) {
  if (!e.target.closest('#model-menu, .model-btn')) closeModelMenu();
}
function menuKeys(e) {
  const items = [...document.querySelectorAll('#model-menu .model-option')];
  const at = items.indexOf(document.activeElement);
  if (e.key === 'Escape') {
    closeModelMenu();
    document.querySelector('.model-btn')?.focus();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  }
}

async function chooseModel(name) {
  closeModelMenu();
  if (S.chat) {
    S.chat.model = name;
    await attempt(() => api('PATCH', `/api/chats/${S.chat.id}`, { model: name }));
  } else S.pending.model = name;
  renderComposer();
  document.querySelector('#composer textarea')?.focus();
}

/** The model menu: every model you have, by the name and description you gave it. */
function openModelMenu(anchor) {
  if (document.getElementById('model-menu')) return closeModelMenu();
  const value = currentModel();
  const models = S.models.models.filter((m) => !m.hidden || m.name === value);
  const rect = anchor.getBoundingClientRect();
  const menu = h('div', { id: 'model-menu', class: 'model-menu', role: 'listbox', 'aria-label': 'Model' },
    models.map((m) =>
      h('button', { type: 'button', class: `model-option${m.name === value ? ' selected' : ''}`, role: 'option', 'aria-selected': String(m.name === value), onclick: () => chooseModel(m.name) },
        h('span', { class: 'model-option-text' },
          h('strong', { text: m.label }),
          h('small', { text: m.description }),
          h('small', { class: 'model-caps', text: [capabilityText(m), m.renamed ? m.name : ''].filter(Boolean).join(' · ') }),
        ),
        m.name === value ? h('span', { class: 'kind-icon', html: icons.check }) : null,
      ),
    ),
    h('a', { class: 'model-menu-foot', href: '#/settings/models', onclick: closeModelMenu, text: 'Rename, hide or get more models…' }),
  );
  // Open upward when the composer sits low on the page, downward otherwise.
  const up = rect.top > window.innerHeight / 2;
  menu.style.right = `${Math.max(8, window.innerWidth - rect.right)}px`;
  if (up) {
    menu.style.bottom = `${window.innerHeight - rect.top + 6}px`;
    menu.style.maxHeight = `${rect.top - 20}px`;
  } else {
    menu.style.top = `${rect.bottom + 6}px`;
    menu.style.maxHeight = `${window.innerHeight - rect.bottom - 20}px`;
  }
  document.body.append(menu);
  (menu.querySelector('.selected') || menu.querySelector('.model-option'))?.focus();
  document.addEventListener('pointerdown', outsideMenu, true);
  document.addEventListener('keydown', menuKeys, true);
}

function modelSelect() {
  if (!S.models.models.length) return h('a', { class: 'model-missing', href: '#/settings/models', text: S.models.loading ? 'Looking for Ollama…' : S.models.ok ? 'Get a model' : 'Ollama not running' });
  const value = currentModel();
  return h('button', { type: 'button', class: 'model-btn', title: 'Choose a model', 'aria-haspopup': 'listbox', onclick: (e) => openModelMenu(e.currentTarget) },
    h('span', { text: modelInfo(value)?.label || value }),
    h('span', { html: icons.chevron }),
  );
}

async function addFiles(files) {
  const vision = modelInfo(currentModel())?.vision;
  for (const file of files) {
    if (file.type.startsWith('image/')) {
      if (!vision) {
        toast(`${currentModel() || 'This model'} cannot see images. Pick a vision model (for example llava or gemma3) to attach them.`, 'error');
        continue;
      }
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      S.draft.images.push({ name: file.name, data: btoa(bin) });
    } else {
      const text = await file.text();
      if (text.includes('\u0000')) {
        toast(`${file.name} is not a text file. Hearth reads text, code, Markdown, CSV and JSON for now.`, 'error');
        continue;
      }
      if (text.length > MAX_ATTACH_CHARS) toast(`${file.name} is long; only the first part was attached.`);
      S.draft.attachments.push({ name: file.name, text: text.slice(0, MAX_ATTACH_CHARS) });
    }
  }
  renderComposer();
}

export function renderComposer() {
  const wrap = document.getElementById('composer');
  if (!wrap) return;
  const old = wrap.querySelector('textarea');
  const text = old?.value || '';
  const hadFocus = document.activeElement === old;
  const caret = old ? [old.selectionStart, old.selectionEnd] : null;
  const input = h('textarea', { rows: 1, placeholder: S.chat?.messages.length ? 'Reply…' : 'Ask anything, or describe something to build', value: text,
    oninput: () => autosize(input),
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (!S.streaming) send(input.value);
      }
    },
    onpaste: (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) {
        e.preventDefault();
        addFiles(files);
      }
    },
  });
  const picker = h('input', { type: 'file', multiple: true, hidden: true, onchange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } });
  const chips = [...S.draft.attachments.map((a, i) => ({ a, i, list: S.draft.attachments, icon: icons.doc })), ...S.draft.images.map((a, i) => ({ a, i, list: S.draft.images, icon: icons.image }))];
  fill(wrap, 
    chips.length ? h('div', { class: 'chips' }, chips.map(({ a, i, list, icon }) => h('span', { class: 'chip' }, h('span', { html: icon }), a.name, h('button', { class: 'chip-x', title: 'Remove', html: icons.close, onclick: () => { list.splice(i, 1); renderComposer(); } })))) : null,
    input,
    h('div', { class: 'composer-row' },
      h('button', { class: 'icon-btn', title: 'Attach files', html: icons.clip, onclick: () => picker.click() }),
      picker,
      h('span', { class: 'grow' }),
      modelSelect(),
      S.streaming
        ? h('button', { class: 'send stop', title: 'Stop', html: icons.stop, onclick: () => api('POST', `/api/chats/${S.chat.id}/stop`, {}).catch(() => {}) })
        : h('button', { class: 'send', title: 'Send', html: icons.send, onclick: () => send(input.value) }),
    ),
  );
  autosize(input);
  if (hadFocus) {
    input.focus();
    if (caret) input.setSelectionRange(caret[0], caret[1]);
  }
}

function autosize(input) {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 260)}px`;
}

// ---------- talking to the server

function handleEvent(e, chatId) {
  if (S.chat?.id !== chatId) return;
  switch (e.type) {
    case 'message_start':
      S.live = { ...e.message };
      renderThread();
      break;
    case 'delta':
      if (S.live?.id !== e.id) return;
      if (e.content) S.live.content += e.content;
      if (e.thinking) S.live.thinking = (S.live.thinking || '') + e.thinking;
      if (!frame) frame = requestAnimationFrame(renderLive);
      break;
    case 'message_end': {
      S.live = null;
      const m = e.message;
      if ((m.content || m.thinking || m.toolCalls || m.error) && !S.chat.messages.some((x) => x.id === m.id)) S.chat.messages.push(m);
      renderThread();
      if (S.panel) {
        if (S.index.artifacts.get(S.panel.id)?.versions[S.panel.version - 1]?.kind !== 'code') S.panel.tab = 'preview';
        renderPanel();
      }
      break;
    }
    case 'tool_result':
      if (!S.chat.messages.some((x) => x.id === e.message.id)) S.chat.messages.push(e.message);
      renderThread();
      break;
    case 'approval':
      S.approval = e;
      renderThread({ stick: true });
      break;
    case 'approval_done':
      S.approval = null;
      renderThread();
      break;
    default:
  }
}

async function consume(res, chatId) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (line.trim()) handleEvent(JSON.parse(line), chatId);
    }
  }
}

async function runStream(start, chatId) {
  S.streaming = true;
  seenLiveArtifacts = new Set();
  renderComposer();
  renderThread({ stick: true });
  try {
    const res = await start();
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'The message could not be sent');
    await consume(res, chatId);
  } catch (err) {
    toast(err.message || String(err), 'error');
  } finally {
    if (S.chat?.id === chatId) {
      S.streaming = false;
      S.live = null;
      S.approval = null;
      const fresh = await api('GET', `/api/chats/${chatId}`).catch(() => null);
      if (fresh && S.chat?.id === chatId) S.chat = fresh;
      renderThread();
      renderComposer();
      if (S.panel) renderPanel();
    }
    refreshState().catch(() => {});
  }
}

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });

export async function send(text) {
  const content = text.trim();
  const { attachments, images } = S.draft;
  if (S.streaming || (!content && !attachments.length && !images.length)) return;
  if (!S.models.models.length && !S.models.loading) {
    toast(S.models.ok ? 'Download a model first, under Settings.' : S.models.error || 'Ollama is not running', 'error');
    return;
  }
  if (!S.chat) {
    const chat = await attempt(() => api('POST', '/api/chats', { projectId: S.pending.projectId, model: S.pending.model }));
    if (!chat) return;
    S.chat = chat;
    history.replaceState(null, '', `#/chat/${chat.id}`);
    renderChat();
    refreshState().catch(() => {});
  }
  const chatId = S.chat.id;
  const body = { content, attachments, images: images.map((i) => i.data) };
  S.chat.messages.push({ id: `local_${Date.now()}`, role: 'user', content, attachments: attachments.length ? attachments : undefined, images: body.images.length ? body.images : undefined });
  S.draft = { attachments: [], images: [] };
  const input = document.querySelector('#composer textarea');
  if (input) input.value = '';
  if (S.chat.title === 'New chat') {
    S.chat.title = content.slice(0, 60) || 'New chat';
    renderHead();
  }
  await runStream(() => post(`/api/chats/${chatId}/messages`, body), chatId);
}

async function regenerate() {
  if (S.streaming) return;
  const chatId = S.chat.id;
  let i = S.chat.messages.length - 1;
  while (i >= 0 && S.chat.messages[i].role !== 'user') i--;
  S.chat.messages.length = i + 1;
  await runStream(() => post(`/api/chats/${chatId}/regenerate`), chatId);
}

// ---------- the view

function renderHead() {
  const head = document.getElementById('chat-head');
  if (!head || !S.chat) return;
  const project = S.data.projects.find((p) => p.id === S.chat.projectId);
  const title = h('button', { class: 'chat-title', title: 'Rename', text: S.chat.title, onclick: () => {
      const input = h('input', { class: 'input', value: S.chat.title });
      const save = async () => {
        const next = input.value.trim() || S.chat.title;
        S.chat.title = next;
        await attempt(() => api('PATCH', `/api/chats/${S.chat.id}`, { title: next }));
        renderHead();
        refreshState();
      };
      input.addEventListener('keydown', (e) => (e.key === 'Enter' ? input.blur() : e.key === 'Escape' ? renderHead() : null));
      input.addEventListener('blur', save, { once: true });
      title.replaceWith(input);
      input.focus();
      input.select();
    } });
  fill(head, 
    project ? h('a', { class: 'crumb', href: `#/project/${project.id}`, html: icons.folder }, project.name) : null,
    project ? h('span', { class: 'muted', text: '/' }) : null,
    title,
    h('span', { class: 'grow' }),
    h('button', { class: 'icon-btn', title: 'Delete chat', html: icons.trash, onclick: () => confirmDialog('Delete this chat?', 'The conversation and its artifacts will be removed from this computer.', 'Delete', async () => {
        await api('DELETE', `/api/chats/${S.chat.id}`);
        await refreshState();
        location.hash = '#/new';
      }) }),
  );
}

export function renderChat() {
  const main = document.getElementById('main');
  fill(main, 
    h('div', { class: 'chat' },
      h('header', { class: 'chat-head', id: 'chat-head' }),
      h('div', { class: 'scroll' }, h('div', { class: 'thread', id: 'thread' })),
      h('div', { class: 'composer-wrap' }, h('div', { class: 'composer', id: 'composer' }), h('p', { class: 'fineprint', text: 'Runs on your computer. Local models make mistakes — check anything important.' })),
    ),
  );
  renderHead();
  renderThread({ stick: true });
  renderComposer();
  main.querySelector('textarea')?.focus();
}

export async function showChat(id) {
  if (S.chat?.id === id && document.getElementById('thread')) return;
  closePanel();
  S.live = null;
  S.approval = null;
  S.streaming = false;
  S.draft = { attachments: [], images: [] };
  const chat = await attempt(() => api('GET', `/api/chats/${id}`));
  if (!chat) {
    location.hash = '#/new';
    return;
  }
  S.chat = chat;
  renderChat();
  stateChanged();
  if (chat.running) runStream(() => fetch(`/api/chats/${id}/stream`), id); // rejoin a reply still being written
}

export function showNew(projectId = null) {
  closePanel();
  S.chat = null;
  S.live = null;
  S.streaming = false;
  S.draft = { attachments: [], images: [] };
  S.pending = { projectId: projectId && S.data.projects.some((p) => p.id === projectId) ? projectId : null, model: null };
  const project = S.data.projects.find((p) => p.id === S.pending.projectId);
  const name = S.data.settings.userName;
  const hour = new Date().getHours();
  const hello = hour < 5 ? 'Still up' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const main = document.getElementById('main');
  fill(main, 
    h('div', { class: 'welcome' },
      h('h1', { text: `${hello}${name ? `, ${name}` : ''}.` }),
      project ? h('p', { class: 'welcome-project' }, h('span', { html: icons.folder }), 'New chat in ', h('a', { href: `#/project/${project.id}`, text: project.name })) : h('p', { class: 'muted', text: 'What are we working on?' }),
      h('div', { class: 'composer big', id: 'composer' }),
      h('div', { class: 'suggestions' }, SUGGESTIONS.map((s) => h('button', { class: 'suggestion', text: s, onclick: () => { const t = main.querySelector('textarea'); t.value = s; t.focus(); } }))),
    ),
  );
  renderComposer();
  main.querySelector('textarea')?.focus();
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('.copy-code');
  if (btn) copyText(btn.closest('.code').querySelector('code').textContent);
});
