// A small Markdown renderer. Everything is HTML-escaped before any tag is
// added, so a model's reply can never inject markup of its own.

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const safeUrl = (url) => /^(https?:\/\/|mailto:|#)/i.test(url);

function inline(text) {
  const held = [];
  const hold = (html) => `\u0000${held.push(html) - 1}\u0000`;
  // Code spans first, so nothing inside them is formatted.
  let s = text.replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, (m, ticks, code) => hold(`<code>${esc(code.trim())}</code>`));
  s = esc(s);
  s = s.replace(/!?\[([^\]\n]+)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, (m, label, url) => (safeUrl(url) ? hold(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`) : label));
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)\]])/g, (m, pre, url) => pre + hold(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`));
  s = s
    .replace(/\*\*(?!\s)([\s\S]+?)(?<!\s)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?!\s)([\s\S]+?)(?<!\s)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/\*(?![\s*])([^*\n]+?)(?<!\s)\*/g, '<em>$1</em>')
    .replace(/(^|[^\w])_(?!\s)([^_\n]+?)(?<!\s)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(?!\s)([^~\n]+?)~~/g, '<del>$1</del>');
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => held[Number(i)]);
}

function codeBlock(code, lang) {
  return `<div class="code"><div class="code-head"><span>${esc(lang || 'text')}</span><button type="button" class="copy-code">Copy</button></div><pre><code>${esc(code)}</code></pre></div>`;
}

const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const HR_RE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const HEAD_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE_RE = /^\s{0,3}(```+|~~~+)\s*([\w+#.-]*)/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

const indentOf = (line) => line.match(/^\s*/)[0].length;

function list(lines) {
  const base = indentOf(lines[0]);
  const first = lines[0].match(LIST_RE);
  const ordered = /\d/.test(first[2]);
  const items = [];
  for (const line of lines) {
    const m = line.match(LIST_RE);
    if (m && m[1].length <= base + 1) items.push({ text: [m[3]], rest: [] });
    else if (items.length) items[items.length - 1].rest.push(line);
  }
  const html = items.map((item) => {
    const rest = item.rest.slice();
    while (rest.length && rest[0].trim() && !LIST_RE.test(rest[0])) item.text.push(rest.shift().trim());
    let body = inline(item.text.join('\n')).replace(/\n/g, '<br>');
    const task = body.match(/^\[( |x|X)\]\s+/);
    if (task) body = `<input type="checkbox" disabled${task[1] === ' ' ? '' : ' checked'}> ${body.slice(task[0].length)}`;
    const nested = rest.filter((l, i) => l.trim() || i < rest.length - 1);
    const min = Math.min(...nested.filter((l) => l.trim()).map(indentOf));
    const child = nested.length && nested.some((l) => l.trim()) ? renderMarkdown(nested.map((l) => l.slice(Math.min(min, indentOf(l)))).join('\n')) : '';
    return `<li>${body}${child}</li>`;
  });
  const start = ordered && Number(first[2].replace(/\D/g, '')) !== 1 ? ` start="${Number(first[2].replace(/\D/g, ''))}"` : '';
  return ordered ? `<ol${start}>${html.join('')}</ol>` : `<ul>${html.join('')}</ul>`;
}

function table(header, rows) {
  const cells = (line) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  const head = cells(header);
  const body = rows.map((r) => `<tr>${head.map((_, i) => `<td>${inline(cells(r)[i] || '')}</td>`).join('')}</tr>`);
  return `<div class="table-wrap"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.join('')}</tbody></table></div>`;
}

export function renderMarkdown(source) {
  const lines = String(source || '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if ((m = line.match(FENCE_RE))) {
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(m[1])) buf.push(lines[i++]);
      i++;
      out.push(codeBlock(buf.join('\n'), m[2]));
    } else if (!line.trim()) {
      i++;
    } else if ((m = line.match(HEAD_RE))) {
      out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`);
      i++;
    } else if (HR_RE.test(line)) {
      out.push('<hr>');
      i++;
    } else if (/^\s{0,3}>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) buf.push(lines[i++].replace(/^\s{0,3}>\s?/, ''));
      out.push(`<blockquote>${renderMarkdown(buf.join('\n'))}</blockquote>`);
    } else if (LIST_RE.test(line)) {
      const buf = [];
      while (i < lines.length) {
        const l = lines[i];
        if (LIST_RE.test(l) || /^\s+\S/.test(l)) buf.push(l);
        else if (!l.trim() && i + 1 < lines.length && (LIST_RE.test(lines[i + 1]) || /^\s+\S/.test(lines[i + 1]))) buf.push(l);
        else break;
        i++;
      }
      out.push(list(buf));
    } else if (line.includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && TABLE_SEP_RE.test(lines[i + 1])) {
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(lines[i++]);
      out.push(table(line, rows));
    } else {
      const buf = [];
      while (i < lines.length && lines[i].trim() && !FENCE_RE.test(lines[i]) && !HEAD_RE.test(lines[i]) && !HR_RE.test(lines[i]) && !/^\s{0,3}>/.test(lines[i]) && !(buf.length && LIST_RE.test(lines[i]))) {
        buf.push(lines[i++]);
      }
      out.push(`<p>${inline(buf.join('\n')).replace(/\n/g, '<br>')}</p>`);
    }
  }
  return out.join('');
}
