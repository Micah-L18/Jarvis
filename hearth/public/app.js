// Entry point: the sidebar and the router.
import { S, h, fill, icons, onState, refreshState, refreshModels, timeAgo } from './ui.js';
import { showChat, showNew, renderComposer, closeModelMenu } from './chat.js';
import { showProjects, showProject, showSchedules, showPlugins, showSettings, renderSettings } from './views.js';

const NAV = [
  ['#/projects', 'Projects', icons.folder],
  ['#/schedules', 'Schedules', icons.clock],
  ['#/plugins', 'Plugins', icons.plug],
  ['#/settings', 'Settings', icons.gear],
];

function renderSidebar() {
  const hash = location.hash || '#/new';
  const m = S.models;
  const chats = S.data.chats.filter((c) => c.count > 0 || c.id === S.chat?.id);
  fill(document.getElementById('sidebar'), 
    h('div', { class: 'brand' }, h('img', { src: '/icon.svg', alt: '', width: 26, height: 26 }), h('span', { text: 'Hearth' }),
      h('button', { class: 'icon-btn collapse', title: 'Hide sidebar', html: icons.menu, onclick: () => toggleSidebar(false) })),
    h('a', { class: 'new-chat', href: '#/new' }, h('span', { html: icons.plus }), 'New chat'),
    h('nav', {}, NAV.map(([href, label, icon]) => h('a', { class: `nav-link${hash.startsWith(href.slice(0, -1)) ? ' active' : ''}`, href }, h('span', { html: icon }), label,
      href === '#/schedules' && S.data.chats.some((c) => c.unread) ? h('span', { class: 'unread-dot', title: 'New results' }) : null))),
    h('div', { class: 'recents-label', text: 'Recent chats' }),
    h('div', { class: 'recents' },
      chats.length
        ? chats.map((c) => h('a', { class: `recent${hash === `#/chat/${c.id}` ? ' active' : ''}`, href: `#/chat/${c.id}`, title: `${c.title} · ${timeAgo(c.updatedAt)}` },
            c.running ? h('span', { class: 'spinner' }) : c.unread ? h('span', { class: 'unread-dot' }) : null,
            c.scheduleId ? h('span', { class: 'mini', html: icons.clock }) : null,
            h('span', { class: 'recent-title', text: c.title })))
        : h('p', { class: 'muted small pad', text: 'Your conversations will appear here.' }),
    ),
    h('a', { class: 'side-foot', href: '#/settings' },
      h('span', { class: `dot ${m.loading ? 'starting' : m.ok && m.models.length ? 'connected' : 'error'}` }),
      h('span', { text: m.loading ? 'Looking for Ollama…' : !m.ok ? 'Ollama is not running' : m.models.length ? `Ollama · ${m.models.length} model${m.models.length === 1 ? '' : 's'}` : 'Ollama · no models yet' })),
  );
}

const narrow = window.matchMedia('(max-width: 900px)');
/** Show or hide the sidebar. On a narrow window it slides over the page instead of sitting beside it. */
function toggleSidebar(show) {
  const app = document.getElementById('app');
  if (narrow.matches) app.classList.toggle('side-open', show);
  else app.classList.toggle('no-side', !show);
}

async function route() {
  const [, name = 'new', arg] = (location.hash.slice(1) || '/new').split('/');
  closeModelMenu();
  document.getElementById('app').classList.remove('side-open');
  if (name !== 'chat' && name !== 'new') {
    S.chat = null;
    const { closePanel } = await import('./panel.js');
    closePanel();
  }
  switch (name) {
    case 'chat': await showChat(arg); break;
    case 'projects': showProjects(); break;
    case 'project': await showProject(arg); break;
    case 'schedules': showSchedules(); break;
    case 'plugins': showPlugins(); break;
    case 'settings': await showSettings(arg); break;
    default: showNew(arg);
  }
  renderSidebar();
}

async function boot() {
  try {
    await refreshState();
  } catch (err) {
    fill(document.getElementById('main'), h('div', { class: 'welcome' }, h('h1', { text: 'Hearth is not running' }), h('p', { class: 'muted', text: err.message })));
    return;
  }
  document.documentElement.dataset.theme = S.data.settings.theme;
  onState(() => {
    renderSidebar();
    renderComposer();
    // Pages that show live status follow background changes, unless you are mid-edit.
    if (document.querySelector('dialog[open]') || document.querySelector('#main :is(input, textarea, select):focus')) return;
    const hash = location.hash;
    if (hash.startsWith('#/settings')) renderSettings();
    else if (hash.startsWith('#/schedules')) showSchedules();
    else if (hash.startsWith('#/plugins')) showPlugins();
    else if (hash === '#/projects') showProjects();
  });
  const toggle = document.getElementById('side-toggle');
  toggle.innerHTML = icons.menu;
  toggle.addEventListener('click', () => toggleSidebar(true));
  document.getElementById('main').addEventListener('click', () => document.getElementById('app').classList.remove('side-open'));
  window.addEventListener('hashchange', route);
  await route();
  refreshModels();
  // Scheduled runs and plugin status change in the background; keep the sidebar honest.
  setInterval(() => {
    if (!document.hidden) refreshState().catch(() => {});
  }, 15000);
  window.addEventListener('focus', () => refreshModels());
}

boot();
