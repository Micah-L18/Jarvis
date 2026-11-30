// Projects, schedules, plugins and settings pages.
import { S, h, fill, api, icons, toast, attempt, refreshState, refreshModels, dialog, confirmDialog, field, timeAgo, bytes } from './ui.js';

const main = () => document.getElementById('main');
const page = (title, subtitle, action, ...body) =>
  h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('div', {}, h('h1', { text: title }), subtitle ? h('p', { class: 'muted', text: subtitle }) : null), action),
    ...body,
  );
const empty = (icon, title, text) => h('div', { class: 'empty' }, h('span', { class: 'empty-icon', html: icon }), h('strong', { text: title }), h('p', { class: 'muted', text }));

const modelOptions = (selected, blank = 'Default model') => [
  h('option', { value: '', text: blank, selected: !selected }),
  ...S.models.models.map((m) => h('option', { value: m.name, text: m.name, selected: m.name === selected })),
  selected && !S.models.models.some((m) => m.name === selected) ? h('option', { value: selected, text: `${selected} (not installed)`, selected: true }) : null,
];
const projectOptions = (selected) => [h('option', { value: '', text: 'No project', selected: !selected }), ...S.data.projects.map((p) => h('option', { value: p.id, text: p.name, selected: p.id === selected }))];

// ---------------------------------------------------------------- projects

export function showProjects() {
  const create = () => {
    const name = h('input', { class: 'input', placeholder: 'Trip to Lisbon' });
    const description = h('input', { class: 'input', placeholder: 'What is this project for?' });
    dialog({
      title: 'New project',
      body: [field('Name', name), field('Description', description, 'Optional')],
      actions: [{ label: 'Cancel', run: () => true }, { label: 'Create project', primary: true, run: async () => {
        if (!name.value.trim()) throw new Error('Give the project a name');
        const p = await api('POST', '/api/projects', { name: name.value.trim(), description: description.value.trim() });
        await refreshState();
        location.hash = `#/project/${p.id}`;
        return true;
      } }],
    });
    name.focus();
  };
  const cards = S.data.projects.map((p) => {
    const chats = S.data.chats.filter((c) => c.projectId === p.id).length;
    return h('a', { class: 'card', href: `#/project/${p.id}` },
      h('span', { class: 'kind-icon', html: icons.folder }),
      h('strong', { text: p.name }),
      h('p', { class: 'muted', text: p.description || 'No description' }),
      h('small', { class: 'muted', text: `${chats} chat${chats === 1 ? '' : 's'} · ${p.files.length} file${p.files.length === 1 ? '' : 's'}` }),
    );
  });
  fill(main(), 
    page('Projects', 'A project keeps its own instructions and reference files, and every chat inside it starts with them.',
      h('button', { class: 'btn primary', onclick: create }, h('span', { html: icons.plus }), 'New project'),
      cards.length ? h('div', { class: 'grid' }, cards) : empty(icons.folder, 'No projects yet', 'Create one to give a group of chats shared instructions and knowledge.'),
    ),
  );
}

export async function showProject(id) {
  const project = await attempt(() => api('GET', `/api/projects/${id}`));
  if (!project) {
    location.hash = '#/projects';
    return;
  }
  const reload = async () => {
    await refreshState();
    showProject(id);
  };
  const name = h('input', { class: 'input title-input', value: project.name, onchange: async () => { await attempt(() => api('PATCH', `/api/projects/${id}`, { name: name.value })); refreshState(); } });
  const description = h('input', { class: 'input', value: project.description, placeholder: 'What is this project for?', onchange: () => attempt(() => api('PATCH', `/api/projects/${id}`, { description: description.value })) });
  const saved = h('span', { class: 'muted small' });
  const instructions = h('textarea', { class: 'input', rows: 7, value: project.instructions, placeholder: 'How should the assistant behave in this project? For example: "You are helping me plan a two-week trip. Keep answers short and always give prices in euros."',
    onchange: async () => {
      await attempt(() => api('PATCH', `/api/projects/${id}`, { instructions: instructions.value }));
      saved.textContent = 'Saved';
      setTimeout(() => (saved.textContent = ''), 1500);
    } });
  const picker = h('input', { type: 'file', multiple: true, hidden: true, onchange: async (e) => {
      for (const file of e.target.files) {
        const text = await file.text();
        if (text.includes('\u0000')) {
          toast(`${file.name} is not a text file. Hearth reads text, code, Markdown, CSV and JSON for now.`, 'error');
          continue;
        }
        await attempt(() => api('POST', `/api/projects/${id}/files`, { name: file.name, text }));
      }
      reload();
    } });
  const total = project.files.reduce((n, f) => n + f.size, 0);
  const budget = Math.floor((S.data.settings.numCtx || 8192) * 4 * 0.35);
  const chats = S.data.chats.filter((c) => c.projectId === id);

  fill(main(), 
    h('div', { class: 'page' },
      h('a', { class: 'back', href: '#/projects', text: '← All projects' }),
      h('header', { class: 'page-head' }, h('div', { class: 'grow' }, name, description),
        h('div', { class: 'row' },
          h('a', { class: 'btn primary', href: `#/new/${id}` }, h('span', { html: icons.plus }), 'New chat'),
          h('button', { class: 'icon-btn', title: 'Delete project', html: icons.trash, onclick: () => confirmDialog('Delete this project?', 'Its instructions and files are removed. Its chats stay, outside any project.', 'Delete', async () => {
              await api('DELETE', `/api/projects/${id}`);
              await refreshState();
              location.hash = '#/projects';
            }) }),
        ),
      ),
      h('div', { class: 'two-col' },
        h('section', {},
          h('h2', { text: 'Chats' }),
          chats.length
            ? h('div', { class: 'list' }, chats.map((c) => h('a', { class: 'list-row', href: `#/chat/${c.id}` }, h('span', { html: icons.chat }), h('span', { class: 'grow', text: c.title }), h('small', { class: 'muted', text: timeAgo(c.updatedAt) }))))
            : h('p', { class: 'muted', text: 'No chats in this project yet.' }),
        ),
        h('section', {},
          h('div', { class: 'section-head' }, h('h2', { text: 'Instructions' }), saved),
          instructions,
          h('div', { class: 'section-head' }, h('h2', { text: 'Knowledge' }), h('button', { class: 'btn small', onclick: () => picker.click() }, h('span', { html: icons.plus }), 'Add files'), picker),
          project.files.length
            ? h('div', { class: 'list' }, project.files.map((f) => h('div', { class: 'list-row' }, h('span', { html: icons.doc }), h('span', { class: 'grow', text: f.name }), h('small', { class: 'muted', text: bytes(f.size) }),
                h('button', { class: 'icon-btn', title: 'Remove', html: icons.close, onclick: async () => { await attempt(() => api('DELETE', `/api/projects/${id}/files/${f.id}`)); reload(); } }))))
            : h('p', { class: 'muted', text: 'Add text files (notes, code, Markdown, CSV) for the assistant to draw on.' }),
          project.files.length ? h('p', { class: 'muted small', text: total <= budget ? 'All of this fits in the model’s context and is included in every chat.' : 'This is more than fits in the model’s context, so each message brings in the most relevant excerpts. A larger context size (Settings) fits more.' }) : null,
        ),
      ),
    ),
  );
}

// ---------------------------------------------------------------- schedules

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n) => String(n).padStart(2, '0');
const clock = (h24, m) => new Date(2000, 0, 1, h24, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

function readCron(cron) {
  const p = String(cron).trim().split(/\s+/);
  const num = (s) => /^\d+$/.test(s);
  if (p.length === 5 && num(p[0]) && p[2] === '*' && p[3] === '*') {
    if (p[1] === '*' && p[4] === '*') return { kind: 'hourly', minute: Number(p[0]), hour: 9, day: 1 };
    if (num(p[1])) {
      const base = { minute: Number(p[0]), hour: Number(p[1]), day: 1 };
      if (p[4] === '*') return { kind: 'daily', ...base };
      if (p[4] === '1-5') return { kind: 'weekdays', ...base };
      if (num(p[4])) return { kind: 'weekly', ...base, day: Number(p[4]) % 7 };
    }
  }
  return { kind: 'custom', minute: 0, hour: 9, day: 1 };
}

export function describeCron(cron) {
  const c = readCron(cron);
  if (c.kind === 'hourly') return `Every hour at :${pad(c.minute)}`;
  if (c.kind === 'daily') return `Every day at ${clock(c.hour, c.minute)}`;
  if (c.kind === 'weekdays') return `Weekdays at ${clock(c.hour, c.minute)}`;
  if (c.kind === 'weekly') return `${DAYS[c.day]}s at ${clock(c.hour, c.minute)}`;
  return `Custom (${cron})`;
}

function editSchedule(existing) {
  const s = existing || { name: '', prompt: '', cron: '0 9 * * *', projectId: '', model: '' };
  const c = readCron(s.cron);
  const name = h('input', { class: 'input', value: s.name, placeholder: 'Morning briefing' });
  const prompt = h('textarea', { class: 'input', rows: 5, value: s.prompt, placeholder: 'What should the assistant do each time? For example: "Write a short plan for my day based on my project notes."' });
  const kind = h('select', { class: 'select' }, [['daily', 'Every day'], ['weekdays', 'Weekdays (Mon–Fri)'], ['weekly', 'Once a week'], ['hourly', 'Every hour'], ['custom', 'Custom (cron)']].map(([v, t]) => h('option', { value: v, text: t, selected: v === c.kind })));
  const time = h('input', { class: 'input', type: 'time', value: `${pad(c.hour)}:${pad(c.minute)}` });
  const day = h('select', { class: 'select' }, DAYS.map((d, i) => h('option', { value: i, text: d, selected: i === c.day })));
  const minute = h('input', { class: 'input', type: 'number', min: 0, max: 59, value: c.minute });
  const custom = h('input', { class: 'input mono', value: s.cron, placeholder: '0 9 * * 1-5' });
  const project = h('select', { class: 'select' }, projectOptions(s.projectId));
  const model = h('select', { class: 'select' }, modelOptions(s.model));
  const when = h('div', { class: 'row wrap' });
  const sync = () => {
    const k = kind.value;
    fill(when, 
      kind,
      k === 'weekly' ? day : '',
      k === 'daily' || k === 'weekdays' || k === 'weekly' ? h('span', { class: 'row' }, 'at', time) : '',
      k === 'hourly' ? h('span', { class: 'row' }, 'at minute', minute) : '',
      k === 'custom' ? custom : '',
    );
  };
  kind.addEventListener('change', sync);
  sync();
  const cron = () => {
    const [hh, mm] = (time.value || '09:00').split(':').map(Number);
    switch (kind.value) {
      case 'daily': return `${mm} ${hh} * * *`;
      case 'weekdays': return `${mm} ${hh} * * 1-5`;
      case 'weekly': return `${mm} ${hh} * * ${day.value}`;
      case 'hourly': return `${Math.min(59, Math.max(0, Number(minute.value) || 0))} * * * *`;
      default: return custom.value.trim();
    }
  };
  dialog({
    title: existing ? 'Edit schedule' : 'New schedule',
    wide: true,
    body: [
      field('Name', name),
      field('Prompt', prompt),
      h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'When' }), when, h('span', { class: 'hint', text: 'Times are in this computer’s time zone. Schedules run while Hearth is running; one missed while it was closed runs once when it next starts.' })),
      h('div', { class: 'row wrap' }, field('Project', project), field('Model', model)),
    ],
    actions: [{ label: 'Cancel', run: () => true }, { label: existing ? 'Save' : 'Create schedule', primary: true, run: async () => {
      if (!prompt.value.trim()) throw new Error('Write the prompt to run');
      const body = { name: name.value.trim() || 'Untitled schedule', prompt: prompt.value, cron: cron(), projectId: project.value || null, model: model.value || null };
      if (existing) await api('PATCH', `/api/schedules/${existing.id}`, body);
      else await api('POST', '/api/schedules', body);
      await refreshState();
      showSchedules();
      return true;
    } }],
  });
  name.focus();
}

export function showSchedules() {
  const rows = S.data.schedules.map((s) => {
    const project = S.data.projects.find((p) => p.id === s.projectId);
    const failed = s.lastStatus && s.lastStatus !== 'ok';
    return h('div', { class: 'item' },
      h('div', { class: 'item-main' },
        h('div', { class: 'item-title' }, h('strong', { text: s.name }), !s.enabled ? h('span', { class: 'tag', text: 'Paused' }) : null),
        h('p', { class: 'muted clamp', text: s.prompt }),
        h('small', { class: 'muted' },
          describeCron(s.cron),
          project ? ` · ${project.name}` : '',
          s.enabled && s.nextRunAt ? ` · next ${new Date(s.nextRunAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : '',
        ),
        s.lastRunAt ? h('small', { class: failed ? 'danger-text' : 'muted' }, failed ? s.lastStatus : `Last ran ${timeAgo(s.lastRunAt)} · `, !failed && s.lastChatId && S.data.chats.some((c) => c.id === s.lastChatId) ? h('a', { href: `#/chat/${s.lastChatId}`, text: 'see result' }) : null) : null,
      ),
      h('div', { class: 'row' },
        h('button', { class: 'btn small', title: 'Run now', onclick: async () => { await attempt(() => api('POST', `/api/schedules/${s.id}/run`, {})); toast('Running now. The result will appear in your chats.'); for (const ms of [800, 4000, 10000]) setTimeout(() => refreshState().catch(() => {}), ms); } }, h('span', { html: icons.play }), 'Run now'),
        h('label', { class: 'switch', title: s.enabled ? 'Pause' : 'Resume' }, h('input', { type: 'checkbox', checked: s.enabled, onchange: async (e) => { await attempt(() => api('PATCH', `/api/schedules/${s.id}`, { enabled: e.target.checked })); await refreshState(); showSchedules(); } }), h('span')),
        h('button', { class: 'icon-btn', title: 'Edit', html: icons.edit, onclick: () => editSchedule(s) }),
        h('button', { class: 'icon-btn', title: 'Delete', html: icons.trash, onclick: () => confirmDialog('Delete this schedule?', 'Chats it already produced are kept.', 'Delete', async () => { await api('DELETE', `/api/schedules/${s.id}`); await refreshState(); showSchedules(); }) }),
      ),
    );
  });
  fill(main(), 
    page('Schedules', 'Prompts that run on their own. Each run shows up as a new chat.',
      h('button', { class: 'btn primary', onclick: () => editSchedule() }, h('span', { html: icons.plus }), 'New schedule'),
      rows.length ? h('div', { class: 'items' }, rows) : empty(icons.clock, 'Nothing scheduled', 'Set up a prompt to run every morning, every week, or on any timetable you like.'),
    ),
  );
}

// ---------------------------------------------------------------- plugins

/** Split a command line the way a shell would, honouring quotes. */
export function splitCommand(line) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(line))) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2] !== undefined ? m[2] : m[3]);
  return out;
}
const quote = (arg) => (/[\s"']/.test(arg) ? `"${arg.replace(/(["\\])/g, '\\$1')}"` : arg);

function editPlugin(existing) {
  const name = h('input', { class: 'input', value: existing?.name || '', placeholder: 'Files' });
  const command = h('input', { class: 'input mono', value: existing ? [existing.command, ...existing.args].map(quote).join(' ') : '', placeholder: 'npx -y @modelcontextprotocol/server-filesystem /path/to/folder' });
  const env = h('textarea', { class: 'input mono', rows: 3, value: existing ? Object.entries(existing.env).map(([k, v]) => `${k}=${v}`).join('\n') : '', placeholder: 'API_KEY=…  (one per line, optional)' });
  const paste = h('textarea', { class: 'input mono', rows: 6, placeholder: '{ "mcpServers": { "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path"] } } }' });
  const parseEnv = () => Object.fromEntries(env.value.split('\n').map((l) => l.trim()).filter((l) => l && l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1)]));
  const done = async () => {
    await refreshState();
    showPlugins();
    return true;
  };
  dialog({
    title: existing ? 'Edit plugin' : 'Add a plugin',
    wide: true,
    body: [
      h('p', { class: 'notice', text: 'A plugin is a program (an MCP server) that Hearth runs on this computer with your permissions. Only add ones you trust.' }),
      field('Name', name),
      field('Command', command, 'The command that starts the MCP server, exactly as you would type it in a terminal.'),
      field('Environment variables', env),
      existing ? null : h('details', {}, h('summary', { text: 'Or paste a JSON config' }), field('Config', paste, 'The "mcpServers" format used by other MCP apps. Every server in it is added.')),
    ],
    actions: [{ label: 'Cancel', run: () => true }, { label: existing ? 'Save and restart' : 'Add plugin', primary: true, run: async () => {
      if (!existing && paste.value.trim()) {
        let config;
        try {
          config = JSON.parse(paste.value);
        } catch {
          throw new Error('That JSON could not be read');
        }
        const servers = Object.entries(config.mcpServers || config);
        if (!servers.length || servers.some(([, s]) => !s || typeof s.command !== 'string')) throw new Error('Expected { "mcpServers": { "name": { "command": "…", "args": [] } } }');
        for (const [key, s] of servers) await api('POST', '/api/plugins', { name: key, command: s.command, args: s.args || [], env: s.env || {} });
        return done();
      }
      const [cmd, ...args] = splitCommand(command.value);
      if (!cmd) throw new Error('Enter the command that starts the plugin');
      const body = { name: name.value.trim() || cmd, command: cmd, args, env: parseEnv() };
      if (existing) await api('PATCH', `/api/plugins/${existing.id}`, body);
      else await api('POST', '/api/plugins', body);
      return done();
    } }],
  });
  name.focus();
}

const openTools = new Set();
const STATE = { connected: 'Running', starting: 'Starting…', error: 'Not working', off: 'Turned off', stopped: 'Stopped' };

export function showPlugins() {
  const noTools = S.models.models.length && !S.models.models.some((m) => m.tools);
  const cards = S.data.plugins.map((p) =>
    h('div', { class: 'item column' },
      h('div', { class: 'item-row' },
        h('div', { class: 'item-main' },
          h('div', { class: 'item-title' }, h('span', { class: `dot ${p.state}` }), h('strong', { text: p.name }), h('span', { class: 'muted small', text: STATE[p.state] || p.state })),
          h('code', { class: 'cmd', text: [p.command, ...p.args].map(quote).join(' ') }),
          p.error ? h('p', { class: 'danger-text small', text: p.error }) : null,
        ),
        h('div', { class: 'row' },
          h('label', { class: 'switch', title: p.enabled ? 'Turn off' : 'Turn on' }, h('input', { type: 'checkbox', checked: p.enabled, onchange: async (e) => { await attempt(() => api('PATCH', `/api/plugins/${p.id}`, { enabled: e.target.checked })); await refreshState(); showPlugins(); } }), h('span')),
          h('button', { class: 'icon-btn', title: 'Restart', html: icons.retry, onclick: async () => { await attempt(() => api('POST', `/api/plugins/${p.id}/restart`, {})); await refreshState(); showPlugins(); } }),
          h('button', { class: 'icon-btn', title: 'Edit', html: icons.edit, onclick: () => editPlugin(p) }),
          h('button', { class: 'icon-btn', title: 'Remove', html: icons.trash, onclick: () => confirmDialog('Remove this plugin?', 'Hearth stops running it and forgets its settings.', 'Remove', async () => { await api('DELETE', `/api/plugins/${p.id}`); await refreshState(); showPlugins(); }) }),
        ),
      ),
      p.tools.length
        ? h('details', { class: 'tools', open: openTools.has(p.id), ontoggle: (e) => (e.target.open ? openTools.add(p.id) : openTools.delete(p.id)) }, h('summary', { text: `${p.tools.length} tool${p.tools.length === 1 ? '' : 's'}` }),
            p.tools.map((t) => h('div', { class: 'tool-row' },
              h('div', { class: 'grow' }, h('strong', { text: t.name }), h('p', { class: 'muted small clamp', text: t.description })),
              h('select', { class: 'select small', onchange: async (e) => { await attempt(() => api('PATCH', `/api/plugins/${p.id}`, { policy: { [t.name]: e.target.value } })); refreshState(); } },
                [['ask', 'Ask each time'], ['allow', 'Always allow'], ['off', 'Off']].map(([v, label]) => h('option', { value: v, text: label, selected: t.policy === v }))),
            )))
        : null,
    ),
  );
  fill(main(), 
    page('Plugins', 'Give the assistant tools — files, search, calendars, anything with an MCP server.',
      h('button', { class: 'btn primary', onclick: () => editPlugin() }, h('span', { html: icons.plus }), 'Add plugin'),
      noTools ? h('p', { class: 'notice', text: 'None of your installed models can use tools, so plugins will stay idle. Models such as qwen3, llama3.1 or mistral-nemo can.' }) : null,
      cards.length ? h('div', { class: 'items' }, cards) : empty(icons.plug, 'No plugins yet', 'Add an MCP server and the assistant can use its tools, asking you before each use unless you say otherwise.'),
    ),
  );
}

// ---------------------------------------------------------------- settings

export async function showSettings() {
  refreshModels();
  renderSettings();
}

export function renderSettings() {
  const st = S.data.settings;
  const save = async (patch) => {
    await attempt(() => api('PATCH', '/api/settings', patch));
    await refreshState();
    document.documentElement.dataset.theme = S.data.settings.theme;
  };
  const text = (key, props = {}) => h('input', { class: 'input', value: st[key] ?? '', ...props, onchange: (e) => save({ [key]: e.target.value }) });
  const toggle = (key, label, hint) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!st[key], onchange: (e) => save({ [key]: e.target.checked }) }), h('span', {}, h('strong', { text: label }), hint ? h('small', { class: 'muted', text: hint }) : null));
  const m = S.models;
  const status = m.loading
    ? h('p', { class: 'muted', text: 'Looking for Ollama…' })
    : m.ok
      ? h('p', { class: 'ok-text' }, h('span', { class: 'dot connected' }), `Connected to Ollama ${m.version} · ${m.models.length} model${m.models.length === 1 ? '' : 's'} installed`)
      : h('p', { class: 'danger-text' }, h('span', { class: 'dot error' }), m.error);
  const memoryInput = h('input', { class: 'input', placeholder: 'Add something to remember, e.g. "I work in Python and prefer short answers"' });
  const addMemory = async () => {
    if (!memoryInput.value.trim()) return;
    await attempt(() => api('POST', '/api/memory', { text: memoryInput.value }));
    await refreshState();
    renderSettings();
  };
  memoryInput.addEventListener('keydown', (e) => e.key === 'Enter' && addMemory());

  fill(main(), 
    h('div', { class: 'page narrow', id: 'settings-page' },
      h('header', { class: 'page-head' }, h('div', {}, h('h1', { text: 'Settings' }))),
      h('section', { class: 'panel-card' },
        h('h2', { text: 'Ollama' }),
        status,
        field('Address', text('ollamaUrl', { class: 'input mono', onchange: async (e) => { await save({ ollamaUrl: e.target.value.trim() }); refreshModels(); } })),
        field('Default model', h('select', { class: 'select', onchange: (e) => save({ defaultModel: e.target.value }) }, modelOptions(st.defaultModel, 'First installed model')), 'Each chat can still pick its own.'),
        m.ok && !m.models.length ? h('p', { class: 'notice' }, 'No models yet. In a terminal, run ', h('code', { text: 'ollama pull qwen3' }), ' and come back.') : null,
        m.models.length ? h('div', { class: 'model-table' }, m.models.map((x) => h('div', { class: 'model-row' }, h('strong', { text: x.name }), h('span', { class: 'muted small', text: [x.parameters, bytes(x.size)].filter(Boolean).join(' · ') }), h('span', { class: 'grow' }), x.tools ? h('span', { class: 'tag', text: 'tools' }) : null, x.vision ? h('span', { class: 'tag', text: 'vision' }) : null, x.thinking ? h('span', { class: 'tag', text: 'thinking' }) : null))) : null,
        h('div', { class: 'row wrap' },
          field('Context size (tokens)', h('input', { class: 'input', type: 'number', min: 1024, step: 1024, value: st.numCtx, onchange: (e) => save({ numCtx: Number(e.target.value) }) }), 'How much conversation the model sees at once. Bigger needs more memory.'),
          field('Temperature', h('input', { class: 'input', type: 'number', min: 0, max: 2, step: 0.1, value: st.temperature ?? '', placeholder: 'Model default', onchange: (e) => save({ temperature: e.target.value === '' ? null : Number(e.target.value) }) }), 'Lower is steadier, higher is more varied.'),
        ),
        h('button', { class: 'btn small', onclick: refreshModels }, h('span', { html: icons.retry }), 'Check again'),
      ),
      h('section', { class: 'panel-card' },
        h('h2', { text: 'You' }),
        field('What should the assistant call you?', text('userName', { placeholder: 'Your name' })),
        field('How should it respond?', h('textarea', { class: 'input', rows: 4, value: st.customInstructions, placeholder: 'Anything it should always keep in mind, e.g. "Be concise. I am a beginner at coding."', onchange: (e) => save({ customInstructions: e.target.value }) }), 'Applies to every chat.'),
      ),
      h('section', { class: 'panel-card' },
        h('h2', { text: 'Memory' }),
        toggle('memoryEnabled', 'Remember things across chats', 'The assistant can save lasting facts about you. They stay in a file on this computer.'),
        h('div', { class: 'row' }, memoryInput, h('button', { class: 'btn', text: 'Add', onclick: addMemory })),
        S.data.memory.length
          ? h('div', { class: 'list' }, S.data.memory.map((x) => h('div', { class: 'list-row' }, h('span', { class: 'grow', text: x.text }), h('button', { class: 'icon-btn', title: 'Forget', html: icons.close, onclick: async () => { await attempt(() => api('DELETE', `/api/memory/${x.id}`)); await refreshState(); renderSettings(); } }))))
          : h('p', { class: 'muted', text: 'Nothing remembered yet.' }),
      ),
      h('section', { class: 'panel-card' },
        h('h2', { text: 'Artifacts' }),
        toggle('artifactsEnabled', 'Create artifacts', 'Pages, images, documents and code open in a panel beside the chat.'),
        toggle('artifactsAllowCdn', 'Let web-page artifacts load libraries from the internet', 'Off: artifacts run fully offline. On: they may load scripts and styles from cdnjs, jsDelivr and unpkg, and nothing else.'),
      ),
      h('section', { class: 'panel-card' },
        h('h2', { text: 'Appearance' }),
        field('Theme', h('select', { class: 'select', onchange: (e) => save({ theme: e.target.value }) }, [['auto', 'Match my system'], ['light', 'Light'], ['dark', 'Dark']].map(([v, t]) => h('option', { value: v, text: t, selected: st.theme === v })))),
      ),
    ),
  );
}
