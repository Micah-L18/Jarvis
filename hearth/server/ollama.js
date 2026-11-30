// A small client for Ollama's HTTP API.

export class OllamaError extends Error {
  constructor(message, { status = 0, unreachable = false } = {}) {
    super(message);
    this.status = status;
    this.unreachable = unreachable;
  }
}

export class Ollama {
  /** @param {() => string} getUrl where Ollama lives; read on every call so a settings change applies at once */
  constructor(getUrl) {
    this.getUrl = getUrl;
    this.caps = new Map();
  }

  get base() {
    return String(this.getUrl() || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  }

  async request(path, body, { signal, timeoutMs } = {}) {
    const signals = [signal, timeoutMs ? AbortSignal.timeout(timeoutMs) : null].filter(Boolean);
    let res;
    try {
      res = await fetch(this.base + path, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: signals.length ? AbortSignal.any(signals) : undefined,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new OllamaError(`Can't reach Ollama at ${this.base}. Start it with "ollama serve" (or open the Ollama app), then try again.`, { unreachable: true });
    }
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.json()).error || '';
      } catch {
        /* not JSON */
      }
      throw new OllamaError(detail || `Ollama answered with HTTP ${res.status}`, { status: res.status });
    }
    return res;
  }

  async version() {
    return (await (await this.request('/api/version', null, { timeoutMs: 4000 })).json()).version;
  }

  async models() {
    const data = await (await this.request('/api/tags', null, { timeoutMs: 8000 })).json();
    return (data.models || []).map((m) => ({
      name: m.name,
      size: m.size,
      parameters: m.details?.parameter_size || '',
      family: m.details?.family || '',
    }));
  }

  /** What a model can do: tools, vision, thinking. Cached for a minute. */
  async capabilities(model) {
    const hit = this.caps.get(model);
    if (hit && Date.now() - hit.at < 60_000) return hit.value;
    const data = await (await this.request('/api/show', { model }, { timeoutMs: 15000 })).json();
    const list = data.capabilities || [];
    let contextLength = 0;
    for (const [key, value] of Object.entries(data.model_info || {})) {
      if (key.endsWith('.context_length')) contextLength = Number(value) || 0;
    }
    const value = { tools: list.includes('tools'), vision: list.includes('vision'), thinking: list.includes('thinking'), contextLength };
    this.caps.set(model, { at: Date.now(), value });
    return value;
  }

  /** Stream a chat. Yields each JSON line Ollama sends. */
  async *chat({ model, messages, tools, options, signal }) {
    const body = { model, messages, stream: true };
    if (tools?.length) body.tools = tools;
    if (options && Object.keys(options).length) body.options = options;
    const res = await this.request('/api/chat', body, { signal });
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        const data = JSON.parse(line);
        if (data.error) throw new OllamaError(data.error);
        yield data;
      }
    }
    if (buffer.trim()) {
      const data = JSON.parse(buffer);
      if (data.error) throw new OllamaError(data.error);
      yield data;
    }
  }
}
