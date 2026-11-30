// Project knowledge: small projects go into the prompt whole; large ones are
// cut into chunks and the best-matching chunks are picked by keyword (BM25).

const STOP = new Set('a an and are as at be but by for from has have i if in is it its of on or that the this to was were what when where which who will with you your'.split(' '));

export function tokenize(text) {
  return (String(text).toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) || []).filter((t) => !STOP.has(t));
}

export function chunkText(text, size = 1200) {
  const chunks = [];
  let current = '';
  for (const para of String(text).split(/\n{2,}/)) {
    if (current && current.length + para.length + 2 > size) {
      chunks.push(current);
      current = '';
    }
    if (para.length > size) {
      for (let i = 0; i < para.length; i += size) chunks.push(para.slice(i, i + size));
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  if (current.trim()) chunks.push(current);
  return chunks;
}

export function totalChars(files) {
  return files.reduce((n, f) => n + (f.text?.length || 0), 0);
}

/** Best chunks for a query, most relevant first. */
export function search(files, query, { limit = 6 } = {}) {
  const docs = [];
  for (const file of files) {
    for (const text of chunkText(file.text || '')) docs.push({ file: file.name, text, tokens: tokenize(text) });
  }
  const terms = [...new Set(tokenize(query))];
  if (!docs.length || !terms.length) return [];
  const avg = docs.reduce((n, d) => n + d.tokens.length, 0) / docs.length || 1;
  const df = new Map();
  for (const d of docs) for (const t of new Set(d.tokens)) df.set(t, (df.get(t) || 0) + 1);
  const k1 = 1.4;
  const b = 0.75;
  const scored = docs.map((d) => {
    const tf = new Map();
    for (const t of d.tokens) tf.set(t, (tf.get(t) || 0) + 1);
    let score = 0;
    for (const t of terms) {
      const f = tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (docs.length - df.get(t) + 0.5) / (df.get(t) + 0.5));
      score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.tokens.length) / avg));
    }
    return { file: d.file, text: d.text, score };
  });
  return scored.filter((d) => d.score > 0).sort((a, b2) => b2.score - a.score).slice(0, limit);
}

/** The knowledge section of the prompt, within a character budget. */
export function knowledgeForPrompt(files, query, budget) {
  if (!files.length) return { text: '', partial: false };
  if (totalChars(files) <= budget) {
    return { text: files.map((f) => `<file name="${f.name}">\n${f.text}\n</file>`).join('\n\n'), partial: false };
  }
  const picked = [];
  let used = 0;
  for (const hit of search(files, query, { limit: 40 })) {
    if (used + hit.text.length > budget) continue;
    picked.push(`<excerpt file="${hit.file}">\n${hit.text}\n</excerpt>`);
    used += hit.text.length;
  }
  return { text: picked.join('\n\n'), partial: true };
}
