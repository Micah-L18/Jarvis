// Artifact parsing, shared by the server and the browser.
//
// A model publishes an artifact by wrapping it in a tag inside its reply:
//
//   <artifact id="todo-app" type="html" title="Todo app"> ... </artifact>
//
// Small models often forget the tag and answer with a fenced ```html block
// holding a whole page, so that is picked up as an artifact too.

const CLOSE = '</artifact>';

export function slug(text, fallback = 'artifact') {
  const s = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || fallback;
}

export function parseAttrs(source) {
  const out = {};
  const re = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(source))) out[m[1].toLowerCase()] = m[2] ?? m[3];
  return out;
}

export function kindOf(type) {
  const t = String(type || '').toLowerCase().trim();
  if (t === 'html' || t === 'text/html' || t === 'webpage' || t === 'page') return 'html';
  if (t === 'svg' || t === 'image/svg+xml') return 'svg';
  if (t === 'markdown' || t === 'md' || t === 'text/markdown' || t === 'document') return 'markdown';
  return 'code';
}

// Small models copy the example id from the instructions word for word; when
// they do, name the artifact after its title instead.
const PLACEHOLDER_IDS = new Set(['short-kebab-id', 'a-short-name', 'id', 'artifact-id', 'unique-id']);
export function artifactId(attrs) {
  const given = slug(attrs.id || attrs.identifier || '', '');
  if (given && !PLACEHOLDER_IDS.has(given)) return given;
  return slug(attrs.title);
}

// Models like to put a code fence inside the tag. Drop it.
function unfence(content) {
  let s = content.replace(/^\s*\n/, '').replace(/\s+$/, '');
  const open = s.match(/^\s*```[\w+-]*[ \t]*\n/);
  if (open) {
    s = s.slice(open[0].length);
    s = s.replace(/\n?```\s*$/, '');
  }
  return s;
}

function artifactFromTag(attrText, body, complete) {
  const attrs = parseAttrs(attrText);
  const kind = kindOf(attrs.type);
  const language = attrs.language || (kind === 'code' && attrs.type && !attrs.type.includes('/') && attrs.type !== 'code' ? attrs.type : '');
  return {
    type: 'artifact',
    id: artifactId(attrs),
    title: attrs.title || attrs.id || 'Untitled',
    kind,
    language: language.toLowerCase(),
    content: unfence(body),
    complete,
  };
}

const FENCE_RE = /```(html|svg|xml)[ \t]*\n([\s\S]*?)\n```/gi;

function looksLikePage(lang, body) {
  if (lang === 'html') return /<!doctype html|<html[\s>]/i.test(body);
  return /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(body);
}

// Split plain text around fenced blocks that are really whole pages or SVGs.
function splitFences(text, counters, out) {
  let last = 0;
  FENCE_RE.lastIndex = 0;
  let m;
  while ((m = FENCE_RE.exec(text))) {
    const lang = m[1].toLowerCase();
    if (!looksLikePage(lang, m[2])) continue;
    const kind = lang === 'html' ? 'html' : 'svg';
    if (m.index > last) out.push({ type: 'text', text: text.slice(last, m.index) });
    counters[kind] = (counters[kind] || 0) + 1;
    const title = kind === 'html' ? (m[2].match(/<title[^>]*>([^<]{1,80})<\/title>/i)?.[1].trim() || 'Page') : 'Image';
    out.push({
      type: 'artifact',
      id: counters[kind] === 1 ? `auto-${kind}` : `auto-${kind}-${counters[kind]}`,
      title,
      kind,
      language: '',
      content: m[2].trim(),
      complete: true,
    });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
}

// While a reply streams, hide a half-written opening tag at the very end.
function hidePartialTag(text) {
  const i = text.lastIndexOf('<');
  if (i < 0) return text;
  const tail = text.slice(i).toLowerCase();
  if ('<artifact'.startsWith(tail) || /^<artifact\b[^>]*$/.test(tail)) return text.slice(0, i);
  return text;
}

/** Split a reply into text and artifact segments. */
export function parseContent(text, { streaming = false } = {}) {
  const out = [];
  const counters = {};
  const src = String(text || '');
  const openRe = /<artifact\b([^>]*)>/gi;
  let pos = 0;
  for (;;) {
    openRe.lastIndex = pos;
    const m = openRe.exec(src);
    if (!m) break;
    if (m.index > pos) splitFences(src.slice(pos, m.index), counters, out);
    const bodyStart = m.index + m[0].length;
    const end = src.toLowerCase().indexOf(CLOSE, bodyStart);
    if (end < 0) {
      // Unclosed: still streaming, or the model ran out of tokens.
      let body = src.slice(bodyStart);
      const lt = body.lastIndexOf('<');
      if (lt >= 0 && CLOSE.startsWith(body.slice(lt).toLowerCase())) body = body.slice(0, lt);
      out.push(artifactFromTag(m[1], body, false));
      pos = src.length;
      break;
    }
    out.push(artifactFromTag(m[1], src.slice(bodyStart, end), true));
    pos = end + CLOSE.length;
  }
  if (pos < src.length) {
    const rest = src.slice(pos);
    splitFences(streaming ? hidePartialTag(rest) : rest, counters, out);
  }
  return out.filter((s) => s.type === 'artifact' || s.text.trim() !== '');
}

/**
 * Walk a chat's messages and number each artifact's versions.
 * Returns { artifacts: Map<id, {id,title,kind,language,versions[]}>, segments: Map<messageId, segments[]> }
 */
export function indexArtifacts(messages, { streamingId = null } = {}) {
  const artifacts = new Map();
  const segments = new Map();
  for (const msg of messages) {
    if (msg.role !== 'assistant' || !msg.content) continue;
    const segs = parseContent(msg.content, { streaming: msg.id === streamingId });
    for (const seg of segs) {
      if (seg.type !== 'artifact') continue;
      let a = artifacts.get(seg.id);
      if (!a) artifacts.set(seg.id, (a = { id: seg.id, versions: [] }));
      a.title = seg.title;
      a.kind = seg.kind;
      a.language = seg.language;
      a.versions.push({ content: seg.content, complete: seg.complete, messageId: msg.id, kind: seg.kind, title: seg.title, language: seg.language });
      seg.version = a.versions.length;
    }
    segments.set(msg.id, segs);
  }
  return { artifacts, segments };
}

/**
 * For the model's context: keep only the newest copy of each artifact in
 * full, so old versions do not eat the context window.
 */
export function compactHistory(messages) {
  const lastSeen = new Map();
  const tagRe = () => /<artifact\b([^>]*)>([\s\S]*?)<\/artifact>/gi;
  messages.forEach((msg, i) => {
    if (msg.role !== 'assistant' || !msg.content) return;
    for (const m of msg.content.matchAll(tagRe())) {
      const a = parseAttrs(m[1]);
      lastSeen.set(artifactId(a), i);
    }
  });
  return messages.map((msg, i) => {
    if (msg.role !== 'assistant' || !msg.content || !msg.content.toLowerCase().includes('<artifact')) return msg;
    const content = msg.content.replace(tagRe(), (whole, attrText) => {
      const a = parseAttrs(attrText);
      if (lastSeen.get(artifactId(a)) === i) return whole;
      return `<artifact${attrText}>(earlier version, replaced later in this conversation)</artifact>`;
    });
    return content === msg.content ? msg : { ...msg, content };
  });
}
