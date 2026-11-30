// The artifact panel: live preview, source, versions, copy and download.
import { S, h, fill, icons, copyText } from './ui.js';
import { renderMarkdown } from './markdown.js';

const panel = () => document.getElementById('panel');

const EXT = { html: 'html', svg: 'svg', markdown: 'md', python: 'py', javascript: 'js', typescript: 'ts', js: 'js', ts: 'ts', py: 'py', bash: 'sh', shell: 'sh', json: 'json', css: 'css', java: 'java', go: 'go', rust: 'rs', c: 'c', cpp: 'cpp', ruby: 'rb', sql: 'sql', yaml: 'yml' };
export const kindIcon = (kind) => ({ html: icons.page, svg: icons.image, markdown: icons.doc, code: icons.code })[kind] || icons.doc;
export const kindLabel = (a) => ({ html: 'Web page', svg: 'Image', markdown: 'Document' })[a.kind] || (a.language ? `Code · ${a.language}` : 'Code');

export function openPanel(id, version, tab) {
  const artifact = S.index.artifacts.get(id);
  if (!artifact) return;
  const v = Math.min(version || artifact.versions.length, artifact.versions.length);
  S.panel = { id, version: v, tab: tab || (artifact.kind === 'code' ? 'code' : 'preview') };
  renderPanel();
}

export function closePanel() {
  S.panel = null;
  renderPanel();
}

function current() {
  if (!S.panel) return null;
  const artifact = S.index.artifacts.get(S.panel.id);
  if (!artifact) return null;
  const version = artifact.versions[Math.min(S.panel.version, artifact.versions.length) - 1];
  return version ? { artifact, version } : null;
}

export function renderPanel() {
  const el = panel();
  const cur = current();
  document.getElementById('app').classList.toggle('with-panel', !!cur);
  if (!cur) {
    el.hidden = true;
    fill(el, );
    return;
  }
  el.hidden = false;
  const { artifact, version } = cur;
  const canPreview = version.kind !== 'code';
  const tab = canPreview && version.complete ? S.panel.tab : 'code';

  const tabs = canPreview
    ? h('div', { class: 'tabs', role: 'tablist' },
        ['preview', 'code'].map((t) =>
          h('button', { class: `tab ${tab === t ? 'active' : ''}`, role: 'tab', disabled: t === 'preview' && !version.complete, text: t === 'preview' ? 'Preview' : version.kind === 'markdown' ? 'Source' : 'Code', onclick: () => { S.panel.tab = t; renderPanel(); } }),
        ),
      )
    : null;

  const versions = artifact.versions.length > 1
    ? h('select', { class: 'select small', title: 'Version', onchange: (e) => { S.panel.version = Number(e.target.value); renderPanel(); } },
        artifact.versions.map((_, i) => h('option', { value: i + 1, selected: i + 1 === S.panel.version, text: `Version ${i + 1}${i + 1 === artifact.versions.length ? ' (latest)' : ''}` })),
      )
    : null;

  let body;
  if (tab === 'preview' && (version.kind === 'html' || version.kind === 'svg')) {
    body = h('iframe', { class: 'artifact-frame', sandbox: 'allow-scripts allow-modals', referrerpolicy: 'no-referrer', title: version.title, src: `/artifact/${S.chat.id}/${encodeURIComponent(artifact.id)}/${S.panel.version}` });
  } else if (tab === 'preview' && version.kind === 'markdown') {
    body = h('div', { class: 'artifact-doc prose', html: renderMarkdown(version.content) });
  } else {
    body = h('pre', { class: 'artifact-code', id: 'artifact-code' }, h('code', { text: version.content }));
  }

  fill(el, 
    h('header', { class: 'panel-head' },
      h('div', { class: 'panel-title' }, h('span', { class: 'kind-icon', html: kindIcon(version.kind) }), h('div', {}, h('strong', { text: version.title }), h('small', { text: version.complete ? kindLabel(version) : 'Writing…' }))),
      h('div', { class: 'panel-tools' },
        versions,
        tabs,
        h('button', { class: 'icon-btn', title: 'Copy', html: icons.copy, onclick: () => copyText(version.content) }),
        h('button', { class: 'icon-btn', title: 'Download', html: icons.download, onclick: () => download(artifact, version) }),
        h('button', { class: 'icon-btn', title: 'Close', html: icons.close, onclick: closePanel }),
      ),
    ),
    h('div', { class: 'panel-body' }, body),
  );
  if (!version.complete) body.scrollTop = body.scrollHeight;
}

/** While an artifact streams in, just update its text rather than rebuild the panel. */
export function updatePanelLive() {
  const cur = current();
  if (!cur) return;
  const code = document.querySelector('#artifact-code code');
  if (!code || cur.version.complete) return renderPanel();
  const pre = code.parentElement;
  const pinned = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 60;
  code.textContent = cur.version.content;
  if (pinned) pre.scrollTop = pre.scrollHeight;
}

function download(artifact, version) {
  const ext = EXT[version.kind] || EXT[version.language] || version.language || 'txt';
  const url = URL.createObjectURL(new Blob([version.content], { type: 'text/plain' }));
  const a = h('a', { href: url, download: `${artifact.id}.${ext}` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
