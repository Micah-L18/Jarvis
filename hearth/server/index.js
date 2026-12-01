// The HTTP server: a JSON API for the web UI, the UI's static files, and the
// sandboxed pages artifacts render in. It listens on this computer only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, newId } from './store.js';
import { Ollama } from './ollama.js';
import { PluginManager } from './plugins.js';
import { Agent } from './agent.js';
import { Scheduler } from './scheduler.js';
import { indexArtifacts } from '../shared/artifacts.js';
import { CATALOG, MODEL_NAME_RE, present, cleanMeta } from './models.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC = path.join(ROOT, 'public');
const SHARED = path.join(ROOT, 'shared');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const MAX_BODY = 30 * 1024 * 1024;
const MAX_FILE_CHARS = 1_500_000;

const APP_CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";
const CDNS = 'https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com';
const artifactCsp = (allowCdn) =>
  `sandbox allow-scripts allow-modals; default-src 'none'; script-src 'unsafe-inline'${allowCdn ? ` ${CDNS}` : ''}; style-src 'unsafe-inline'${allowCdn ? ` ${CDNS}` : ''}; img-src data: blob:; media-src data: blob:; font-src data:${allowCdn ? ` ${CDNS}` : ''}; form-action 'none'; base-uri 'none'`;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reject(new HttpError(415, 'Send JSON'));
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'That is too large to send'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
        resolve(data);
      } catch {
        reject(new HttpError(400, 'Malformed JSON'));
      }
    });
    req.on('error', reject);
  });
}

function json(res, value, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

function wrapArtifact(version) {
  if (version.kind === 'svg') {
    return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{height:100%;margin:0}body{display:grid;place-items:center;background:#fff}svg{max-width:100%;max-height:100vh}</style></head><body>${version.content}</body></html>`;
  }
  if (/<html[\s>]/i.test(version.content)) return version.content;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>${version.content}</body></html>`;
}

export async function start({ port = 4747, dataDir, ollamaUrl, schedulerTickMs } = {}) {
  const store = new Store(dataDir);
  const ollama = new Ollama(() => ollamaUrl || store.settings.ollamaUrl || process.env.OLLAMA_HOST_URL);
  const plugins = new PluginManager(store);
  const agent = new Agent({ store, ollama, plugins });
  const scheduler = new Scheduler({ store, agent, tickMs: schedulerTickMs });

  const state = () => ({
    settings: store.settings,
    chats: store.chatSummaries().map((c) => ({ ...c, running: agent.isRunning(c.id) })),
    projects: store.projectSummaries(),
    schedules: store.schedules,
    plugins: plugins.describe(),
    memory: store.memory,
  });

  const getChat = (id) => {
    const chat = store.chats.get(id);
    if (!chat) throw new HttpError(404, 'That chat no longer exists');
    return chat;
  };
  const getProject = (id) => {
    const project = store.projects.get(id);
    if (!project) throw new HttpError(404, 'That project no longer exists');
    return project;
  };

  /** Send a running turn's events down the response as JSON lines. */
  function streamRun(req, res, chat) {
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    const unsubscribe = agent.subscribe(chat.id, (event) => {
      res.write(`${JSON.stringify(event)}\n`);
      if (event.type === 'done') res.end();
    });
    if (!unsubscribe) return res.end(`${JSON.stringify({ type: 'done' })}\n`);
    res.on('close', unsubscribe); // the turn itself carries on; the reply is saved either way
  }

  const routes = [];
  const route = (method, pattern, handler) => routes.push({ method, pattern, handler });

  route('GET', /^\/api\/state$/, (req, res) => json(res, state()));

  route('GET', /^\/api\/models$/, async (req, res) => {
    try {
      const [version, models] = await Promise.all([ollama.version(), ollama.models()]);
      const withCaps = await Promise.all(models.map(async (m) => ({ ...m, ...(await ollama.capabilities(m.name).catch(() => ({ tools: false, vision: false, thinking: false, contextLength: 0 }))) })));
      const installed = new Set(models.flatMap((m) => [m.name, m.name.replace(/:latest$/, '')]));
      json(res, { ok: true, version, models: withCaps.map((m) => present(m, store.settings.models[m.name])), catalog: CATALOG.filter((c) => !installed.has(c.name)) });
    } catch (err) {
      json(res, { ok: false, error: err.message, models: [], catalog: [] });
    }
  });

  // Download a model, streaming progress. Closing the connection cancels it.
  route('POST', /^\/api\/models\/pull$/, async (req, res) => {
    const name = String((await readBody(req)).name || '').trim();
    if (!MODEL_NAME_RE.test(name)) throw new HttpError(400, 'That does not look like a model name. Try something like qwen3:8b.');
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    try {
      // A model arrives as several files; add them up for one overall figure.
      const parts = new Map();
      for await (const line of ollama.pull(name, { signal: controller.signal })) {
        if (line.digest && line.total) parts.set(line.digest, { total: line.total, completed: line.completed || 0 });
        const total = [...parts.values()].reduce((n, p) => n + p.total, 0);
        const completed = [...parts.values()].reduce((n, p) => n + p.completed, 0);
        res.write(`${JSON.stringify({ status: line.status || '', total, completed })}\n`);
      }
      res.end(`${JSON.stringify({ done: true })}\n`);
    } catch (err) {
      if (controller.signal.aborted) return res.end();
      const missing = err.status === 404 || /not found|does not exist|manifest/i.test(err.message);
      res.end(`${JSON.stringify({ error: missing ? `Ollama's library has no model called "${name}".` : err.message })}\n`);
    }
  });
  route('DELETE', /^\/api\/models$/, async (req, res) => {
    const name = String((await readBody(req)).name || '');
    if (!MODEL_NAME_RE.test(name)) throw new HttpError(400, 'No such model');
    try {
      await ollama.remove(name);
    } catch (err) {
      throw new HttpError(err.status === 404 ? 404 : 502, err.status === 404 ? 'That model is already gone' : err.message);
    }
    if (store.settings.models[name] || store.settings.defaultModel === name) {
      const { [name]: gone, ...rest } = store.settings.models;
      store.saveSettings({ models: rest, ...(store.settings.defaultModel === name ? { defaultModel: '' } : {}) });
    }
    json(res, { ok: true });
  });

  route('PATCH', /^\/api\/settings$/, async (req, res) => {
    const body = await readBody(req);
    if ('ollamaUrl' in body && !/^https?:\/\/[^\s/]+/i.test(String(body.ollamaUrl))) throw new HttpError(400, 'The Ollama address should look like http://127.0.0.1:11434');
    if ('models' in body) body.models = cleanMeta(body.models);
    if ('numCtx' in body) body.numCtx = Math.min(1_000_000, Math.max(1024, Number(body.numCtx) || 8192));
    store.saveSettings(body);
    json(res, state());
  });

  // ---- chats
  route('POST', /^\/api\/chats$/, async (req, res) => {
    const body = await readBody(req);
    const chat = store.createChat({ projectId: body.projectId && store.projects.has(body.projectId) ? body.projectId : null, model: body.model || null });
    json(res, chat);
  });
  route('GET', /^\/api\/chats\/([\w]+)$/, (req, res, [id]) => {
    const chat = getChat(id);
    if (chat.unread) {
      chat.unread = false;
      store.saveChat(chat, { touch: false });
    }
    json(res, { ...chat, running: agent.isRunning(id) });
  });
  route('PATCH', /^\/api\/chats\/([\w]+)$/, async (req, res, [id]) => {
    const chat = getChat(id);
    const body = await readBody(req);
    if ('title' in body) chat.title = String(body.title || 'Untitled').slice(0, 200);
    if ('model' in body) chat.model = body.model || null;
    if ('projectId' in body) chat.projectId = body.projectId && store.projects.has(body.projectId) ? body.projectId : null;
    store.saveChat(chat, { touch: false });
    json(res, { ok: true });
  });
  route('DELETE', /^\/api\/chats\/([\w]+)$/, (req, res, [id]) => {
    agent.stop(id);
    store.deleteChat(id);
    json(res, { ok: true });
  });
  route('POST', /^\/api\/chats\/([\w]+)\/messages$/, async (req, res, [id]) => {
    const chat = getChat(id);
    const body = await readBody(req);
    if (agent.isRunning(id)) throw new HttpError(409, 'Still answering the last message');
    const content = String(body.content || '');
    const attachments = (Array.isArray(body.attachments) ? body.attachments : []).slice(0, 20).map((a) => ({ name: String(a.name || 'file').slice(0, 200), text: String(a.text || '').slice(0, MAX_FILE_CHARS) }));
    const images = (Array.isArray(body.images) ? body.images : []).slice(0, 8).filter((s) => typeof s === 'string' && /^[A-Za-z0-9+/=]+$/.test(s));
    if (!content.trim() && !attachments.length && !images.length) throw new HttpError(400, 'Nothing to send');
    const message = { id: newId('msg'), role: 'user', content, createdAt: Date.now() };
    if (attachments.length) message.attachments = attachments;
    if (images.length) message.images = images;
    if (!chat.messages.length && chat.title === 'New chat') {
      const first = (content.trim() || attachments[0]?.name || 'Image').replace(/\s+/g, ' ');
      chat.title = first.length > 60 ? `${first.slice(0, 57)}…` : first;
    }
    chat.messages.push(message);
    store.saveChat(chat);
    agent.start(chat);
    streamRun(req, res, chat);
  });
  route('POST', /^\/api\/chats\/([\w]+)\/regenerate$/, (req, res, [id]) => {
    const chat = getChat(id);
    if (agent.isRunning(id)) throw new HttpError(409, 'Still answering');
    let i = chat.messages.length - 1;
    while (i >= 0 && chat.messages[i].role !== 'user') i--;
    if (i < 0) throw new HttpError(400, 'There is nothing to answer yet');
    chat.messages.length = i + 1;
    store.saveChat(chat);
    agent.start(chat);
    streamRun(req, res, chat);
  });
  route('GET', /^\/api\/chats\/([\w]+)\/stream$/, (req, res, [id]) => streamRun(req, res, getChat(id)));
  route('POST', /^\/api\/chats\/([\w]+)\/stop$/, (req, res, [id]) => {
    agent.stop(id);
    json(res, { ok: true });
  });
  route('POST', /^\/api\/chats\/([\w]+)\/approvals\/([\w]+)$/, async (req, res, [id, approvalId]) => {
    const body = await readBody(req);
    const ok = agent.answerApproval(id, approvalId, { allow: !!body.allow, always: !!body.allow && !!body.always });
    json(res, { ok });
  });

  // ---- artifacts render on their own page, locked down by headers
  route('GET', /^\/artifact\/([\w]+)\/([\w-]+)\/(\d+)$/, (req, res, [chatId, artifactId, v]) => {
    const version = indexArtifacts(getChat(chatId).messages).artifacts.get(artifactId)?.versions[Number(v) - 1];
    if (!version || !['html', 'svg'].includes(version.kind)) throw new HttpError(404, 'No such artifact');
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': artifactCsp(store.settings.artifactsAllowCdn && version.kind === 'html'),
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    });
    res.end(wrapArtifact(version));
  });

  // ---- projects
  route('POST', /^\/api\/projects$/, async (req, res) => json(res, store.createProject(await readBody(req))));
  route('GET', /^\/api\/projects\/([\w]+)$/, (req, res, [id]) => json(res, getProject(id)));
  route('PATCH', /^\/api\/projects\/([\w]+)$/, async (req, res, [id]) => {
    const project = getProject(id);
    const body = await readBody(req);
    if ('name' in body) project.name = String(body.name || 'Untitled project').slice(0, 120);
    if ('description' in body) project.description = String(body.description || '').slice(0, 2000);
    if ('instructions' in body) project.instructions = String(body.instructions || '').slice(0, 50_000);
    store.saveProject(project);
    json(res, { ok: true });
  });
  route('DELETE', /^\/api\/projects\/([\w]+)$/, (req, res, [id]) => {
    store.deleteProject(id);
    json(res, { ok: true });
  });
  route('POST', /^\/api\/projects\/([\w]+)\/files$/, async (req, res, [id]) => {
    const project = getProject(id);
    const body = await readBody(req);
    const text = String(body.text || '');
    if (!text.trim()) throw new HttpError(400, 'That file is empty');
    if (text.length > MAX_FILE_CHARS) throw new HttpError(413, 'That file is too large (limit 1.5 MB of text)');
    const file = { id: newId('file'), name: String(body.name || 'untitled.txt').slice(0, 200), size: text.length, text, addedAt: Date.now() };
    project.files.push(file);
    store.saveProject(project);
    json(res, { id: file.id });
  });
  route('DELETE', /^\/api\/projects\/([\w]+)\/files\/([\w]+)$/, (req, res, [id, fileId]) => {
    const project = getProject(id);
    project.files = project.files.filter((f) => f.id !== fileId);
    store.saveProject(project);
    json(res, { ok: true });
  });

  // ---- schedules
  const schedule = (fn) => async (req, res, params) => {
    try {
      return await fn(req, res, params);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, err.message);
    }
  };
  route('POST', /^\/api\/schedules$/, schedule(async (req, res) => json(res, scheduler.create(await readBody(req)))));
  route('PATCH', /^\/api\/schedules\/([\w]+)$/, schedule(async (req, res, [id]) => {
    const s = scheduler.update(id, await readBody(req));
    if (!s) throw new HttpError(404, 'That schedule no longer exists');
    json(res, s);
  }));
  route('DELETE', /^\/api\/schedules\/([\w]+)$/, (req, res, [id]) => json(res, { ok: scheduler.remove(id) }));
  route('POST', /^\/api\/schedules\/([\w]+)\/run$/, (req, res, [id]) => {
    if (!scheduler.find(id)) throw new HttpError(404, 'That schedule no longer exists');
    scheduler.runNow(id);
    json(res, { ok: true });
  });

  // ---- plugins
  route('POST', /^\/api\/plugins$/, async (req, res) => {
    const body = await readBody(req);
    let plugin;
    try {
      plugin = plugins.add(body);
    } catch (err) {
      throw new HttpError(400, err.message);
    }
    if (plugin.enabled) await plugins.start(plugin.id);
    json(res, { id: plugin.id });
  });
  route('PATCH', /^\/api\/plugins\/([\w]+)$/, async (req, res, [id]) => {
    const plugin = plugins.find(id);
    if (!plugin) throw new HttpError(404, 'That plugin no longer exists');
    const body = await readBody(req);
    if ('name' in body) plugin.name = String(body.name || plugin.command).slice(0, 80);
    if ('command' in body && String(body.command).trim()) plugin.command = String(body.command).trim();
    if (Array.isArray(body.args)) plugin.args = body.args.map(String);
    if (body.env && typeof body.env === 'object') plugin.env = Object.fromEntries(Object.entries(body.env).map(([k, v]) => [k, String(v)]));
    if ('enabled' in body) plugin.enabled = !!body.enabled;
    store.savePlugins();
    if (body.policy && typeof body.policy === 'object') {
      for (const [tool, policy] of Object.entries(body.policy)) plugins.setPolicy(id, tool, policy);
    } else if (plugin.enabled) await plugins.start(id);
    else plugins.stop(id);
    json(res, { ok: true });
  });
  route('POST', /^\/api\/plugins\/([\w]+)\/restart$/, async (req, res, [id]) => {
    if (!plugins.find(id)) throw new HttpError(404, 'That plugin no longer exists');
    await plugins.start(id);
    json(res, { ok: true });
  });
  route('DELETE', /^\/api\/plugins\/([\w]+)$/, (req, res, [id]) => json(res, { ok: plugins.remove(id) }));

  // ---- memory
  route('POST', /^\/api\/memory$/, async (req, res) => {
    const item = store.addMemory((await readBody(req)).text);
    if (!item) throw new HttpError(400, 'Write something to remember');
    json(res, item);
  });
  route('DELETE', /^\/api\/memory\/([\w]+)$/, (req, res, [id]) => {
    store.memory = store.memory.filter((m) => m.id !== id);
    store.saveMemory();
    json(res, { ok: true });
  });

  function serveStatic(req, res, pathname) {
    let file;
    if (pathname.startsWith('/shared/')) file = path.join(SHARED, pathname.slice('/shared/'.length));
    else file = path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname);
    const base = pathname.startsWith('/shared/') ? SHARED : PUBLIC;
    if (!file.startsWith(base + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'content-security-policy': APP_CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  }

  let actualPort = port;
  // Only this computer's own browser may talk to the API. A web page elsewhere
  // could otherwise reach http://localhost and, through plugins, run commands.
  function trusted(req) {
    const hosts = [`127.0.0.1:${actualPort}`, `localhost:${actualPort}`, `[::1]:${actualPort}`];
    if (!hosts.includes(req.headers.host || '')) return false;
    const origin = req.headers.origin;
    if (origin !== undefined && !hosts.some((h) => origin === `http://${h}`)) return false;
    const site = req.headers['sec-fetch-site'];
    if (req.method !== 'GET' && site && site !== 'same-origin' && site !== 'none') return false;
    return true;
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!trusted(req)) throw new HttpError(403, 'Hearth only answers its own page on this computer');
      const { pathname } = new URL(req.url, 'http://localhost');
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = pathname.match(r.pattern);
        if (m) return await r.handler(req, res, m.slice(1));
      }
      if (req.method === 'GET' && !pathname.startsWith('/api/')) return serveStatic(req, res, decodeURIComponent(pathname));
      throw new HttpError(404, 'Not found');
    } catch (err) {
      if (res.headersSent) return res.end();
      if (!(err instanceof HttpError)) console.error(err);
      json(res, { error: err instanceof HttpError ? err.message : 'Something went wrong inside Hearth' }, err.status || 500);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', (err) => reject(err.code === 'EADDRINUSE' ? new Error(`Port ${port} is already in use. Is Hearth already running? Try --port ${port + 1}.`) : err));
    server.listen(port, '127.0.0.1', resolve);
  });
  actualPort = server.address().port;
  plugins.startAll();
  scheduler.start();

  return {
    url: `http://127.0.0.1:${actualPort}`,
    port: actualPort,
    store,
    agent,
    plugins,
    scheduler,
    async close() {
      scheduler.stop();
      agent.stopAll();
      plugins.stopAll();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
