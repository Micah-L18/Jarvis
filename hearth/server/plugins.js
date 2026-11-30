// Plugins are MCP servers Hearth starts as child processes. Their tools are
// offered to the model; each tool is "ask" (default), "allow" or "off".
import { McpClient } from './mcp.js';
import { newId } from './store.js';
import { slug } from '../shared/artifacts.js';

export class PluginManager {
  constructor(store) {
    this.store = store;
    this.conns = new Map();
  }

  find(id) {
    return this.store.plugins.find((p) => p.id === id);
  }

  add({ name, command, args = [], env = {}, enabled = true }) {
    const plugin = {
      id: newId('plug'),
      name: String(name || command || 'Plugin').slice(0, 80),
      command: String(command || '').trim(),
      args: Array.isArray(args) ? args.map(String) : [],
      env: env && typeof env === 'object' ? Object.fromEntries(Object.entries(env).map(([k, v]) => [k, String(v)])) : {},
      enabled: !!enabled,
      toolPolicy: {},
      createdAt: Date.now(),
    };
    if (!plugin.command) throw new Error('A plugin needs a command to run');
    this.store.plugins.push(plugin);
    this.store.savePlugins();
    return plugin;
  }

  remove(id) {
    this.stop(id);
    const i = this.store.plugins.findIndex((p) => p.id === id);
    if (i < 0) return false;
    this.store.plugins.splice(i, 1);
    this.store.savePlugins();
    return true;
  }

  async startAll() {
    await Promise.allSettled(this.store.plugins.filter((p) => p.enabled).map((p) => this.start(p.id)));
  }

  async start(id) {
    const plugin = this.find(id);
    if (!plugin) return;
    this.stop(id);
    const conn = { state: 'starting', error: '', tools: [], client: null };
    this.conns.set(id, conn);
    const client = new McpClient({ command: plugin.command, args: plugin.args, env: plugin.env });
    conn.client = client;
    client.onClose = (err) => {
      if (this.conns.get(id) !== conn) return;
      conn.state = 'error';
      conn.error = err.message;
      conn.tools = [];
    };
    try {
      await client.connect();
      conn.tools = await client.listTools();
      if (conn.state === 'starting') conn.state = 'connected';
    } catch (err) {
      conn.state = 'error';
      conn.error = err.message;
      client.close();
    }
  }

  stop(id) {
    const conn = this.conns.get(id);
    if (!conn) return;
    this.conns.delete(id);
    conn.client?.close();
  }

  stopAll() {
    for (const id of [...this.conns.keys()]) this.stop(id);
  }

  /** Plugins with their live status, for the UI. */
  describe() {
    return this.store.plugins.map((p) => {
      const conn = this.conns.get(p.id);
      return {
        ...p,
        state: !p.enabled ? 'off' : conn?.state || 'stopped',
        error: conn?.error || '',
        tools: (conn?.tools || []).map((t) => ({ name: t.name, description: t.description || '', policy: p.toolPolicy[t.name] || 'ask' })),
      };
    });
  }

  /** Every tool the model may be offered right now. */
  modelTools() {
    const out = [];
    const seen = new Set();
    for (const plugin of this.store.plugins) {
      const conn = this.conns.get(plugin.id);
      if (!plugin.enabled || conn?.state !== 'connected') continue;
      for (const tool of conn.tools) {
        const policy = plugin.toolPolicy[tool.name] || 'ask';
        if (policy === 'off') continue;
        let fn = `${slug(plugin.name, 'plugin').replace(/-/g, '_')}__${tool.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
        while (seen.has(fn)) fn = `${fn.slice(0, 62)}_${seen.size}`;
        seen.add(fn);
        out.push({ fn, pluginId: plugin.id, pluginName: plugin.name, toolName: tool.name, description: tool.description || '', parameters: cleanSchema(tool.inputSchema), policy });
      }
    }
    return out;
  }

  setPolicy(pluginId, toolName, policy) {
    const plugin = this.find(pluginId);
    if (!plugin || !['ask', 'allow', 'off'].includes(policy)) return false;
    plugin.toolPolicy[toolName] = policy;
    this.store.savePlugins();
    return true;
  }

  async call(pluginId, toolName, args) {
    const conn = this.conns.get(pluginId);
    if (conn?.state !== 'connected') throw new Error('Plugin is not running');
    return conn.client.callTool(toolName, args);
  }
}

// Ollama wants a plain object schema at the root.
function cleanSchema(schema) {
  const s = schema && typeof schema === 'object' ? schema : {};
  return {
    type: 'object',
    properties: s.properties && typeof s.properties === 'object' ? s.properties : {},
    required: Array.isArray(s.required) ? s.required : [],
  };
}
