// How installed models are presented in the model menu, and a short list of
// models worth downloading.

/** Suggestions, smallest first. Sizes are the download sizes from the Ollama library. */
export const CATALOG = [
  { name: 'llama3.2:3b', label: 'Llama 3.2 · 3B', blurb: 'Very fast and light. Good for quick questions on any recent laptop.', download: '2.0 GB', tools: true },
  { name: 'qwen3:4b', label: 'Qwen 3 · 4B', blurb: 'Fast, thinks before answering, and can use plugins.', download: '2.5 GB', tools: true },
  { name: 'gemma3:4b', label: 'Gemma 3 · 4B', blurb: 'Fast, and can look at images you attach.', download: '3.4 GB', vision: true },
  { name: 'qwen2.5-coder:7b', label: 'Qwen 2.5 Coder · 7B', blurb: 'Tuned for writing and explaining code.', download: '4.7 GB', tools: true },
  { name: 'qwen3:8b', label: 'Qwen 3 · 8B', blurb: 'A balanced everyday model. Wants about 8 GB of free memory.', download: '5.2 GB', tools: true },
  { name: 'gemma3:12b', label: 'Gemma 3 · 12B', blurb: 'Stronger writing, and can look at images. Wants about 12 GB.', download: '8.2 GB', vision: true },
  { name: 'qwen3:14b', label: 'Qwen 3 · 14B', blurb: 'More capable with artifacts and plugins. Wants about 16 GB.', download: '9.3 GB', tools: true },
  { name: 'qwen3:30b', label: 'Qwen 3 · 30B', blurb: 'The most capable here, and the slowest. Wants about 24 GB.', download: '18.6 GB', tools: true },
];

export const MODEL_NAME_RE = /^[a-z0-9][\w.-]*(\/[\w.-]+)*(:[\w.-]+)?$/i;

/** "8.2B" → 8.2e9, "134.52M" → 1.3452e8 */
export function parameterCount(text) {
  const m = String(text || '').match(/^([\d.]+)\s*([KMB])$/i);
  if (!m) return 0;
  return Number(m[1]) * { K: 1e3, M: 1e6, B: 1e9 }[m[2].toUpperCase()];
}

const TIERS = {
  quick: { tier: 'Quick', description: 'Fastest. Best for quick questions and simple tasks.' },
  balanced: { tier: 'Balanced', description: 'A good default for everyday work.' },
  deep: { tier: 'Deep', description: 'Most capable, and slower. For hard problems and bigger builds.' },
};

export function tierOf(model) {
  const n = parameterCount(model.parameters);
  if (!n) return null;
  return n < 5e9 ? 'quick' : n < 20e9 ? 'balanced' : 'deep';
}

/** A model as the menu shows it: your own name and description if you set them, sensible ones if not. */
export function present(model, meta = {}) {
  const tier = tierOf(model);
  return {
    ...model,
    label: String(meta.label || '').trim() || model.name.replace(/:latest$/, ''),
    description: String(meta.description || '').trim() || (tier ? TIERS[tier].description : 'A local model.'),
    tier: tier ? TIERS[tier].tier : '',
    hidden: !!meta.hidden,
    renamed: !!String(meta.label || '').trim(),
  };
}

/** Keep only well-formed entries of the saved per-model settings. */
export function cleanMeta(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const [name, meta] of Object.entries(input).slice(0, 500)) {
    if (!MODEL_NAME_RE.test(name) || !meta || typeof meta !== 'object') continue;
    const entry = {};
    if (String(meta.label || '').trim()) entry.label = String(meta.label).trim().slice(0, 60);
    if (String(meta.description || '').trim()) entry.description = String(meta.description).trim().slice(0, 160);
    if (meta.hidden) entry.hidden = true;
    if (Object.keys(entry).length) out[name] = entry;
  }
  return out;
}
