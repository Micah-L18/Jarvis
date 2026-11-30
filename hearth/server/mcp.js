// A minimal Model Context Protocol client over stdio: enough to list a
// server's tools and call them. Messages are newline-delimited JSON-RPC.
import { spawn } from 'node:child_process';

const PROTOCOL = '2025-06-18';

export class McpClient {
  constructor({ command, args = [], env = {}, cwd, name = 'hearth', version = '0.1.0', timeoutMs = 60_000 }) {
    this.spec = { command, args, env, cwd };
    this.clientInfo = { name, version };
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = '';
    this.closed = false;
    this.onClose = null;
  }

  async connect() {
    const { command, args, env, cwd } = this.spec;
    this.child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      windowsHide: true,
    });
    const started = new Promise((resolve, reject) => {
      this.child.once('spawn', resolve);
      this.child.once('error', (err) => reject(new Error(err.code === 'ENOENT' ? `Command not found: ${command}` : err.message)));
    });
    this.child.on('error', (err) => this.fail(new Error(err.message)));
    this.child.on('exit', (code, signal) => {
      const tail = this.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300);
      this.fail(new Error(`Plugin process exited (${signal || `code ${code}`})${tail ? `: ${tail}` : ''}`));
    });
    this.child.stdin.on('error', () => {});
    this.child.stderr.on('data', (d) => {
      this.stderr = (this.stderr + d).slice(-4000);
    });
    let buffer = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (data) => {
      buffer += data;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) this.receive(line);
      }
    });
    await started;
    const init = await this.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: this.clientInfo }, 30_000);
    this.serverInfo = init.serverInfo || {};
    this.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return this;
  }

  receive(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return; // servers sometimes print logs to stdout
    }
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.error) waiter.reject(new Error(msg.error.message || 'Plugin error'));
      else waiter.resolve(msg.result);
    } else if (msg.id !== undefined && msg.method) {
      // A request from the server. Answer pings; decline the rest.
      if (msg.method === 'ping') this.send({ jsonrpc: '2.0', id: msg.id, result: {} });
      else this.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Not supported by this client' } });
    }
  }

  send(msg) {
    if (this.closed) throw new Error('Plugin is not running');
    this.child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  request(method, params, timeoutMs = this.timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Plugin did not answer "${method}" within ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  fail(err) {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    this.pending.clear();
    this.onClose?.(err);
  }

  async listTools() {
    const tools = [];
    let cursor;
    do {
      const page = await this.request('tools/list', cursor ? { cursor } : {});
      tools.push(...(page.tools || []));
      cursor = page.nextCursor;
    } while (cursor && tools.length < 500);
    return tools;
  }

  /** Call a tool. Returns { text, isError }. */
  async callTool(name, args) {
    const result = await this.request('tools/call', { name, arguments: args || {} });
    const parts = (result.content || []).map((c) => {
      if (c.type === 'text') return c.text;
      if (c.type === 'resource' && c.resource?.text) return c.resource.text;
      return `[${c.type}]`;
    });
    if (!parts.length && result.structuredContent) parts.push(JSON.stringify(result.structuredContent));
    return { text: parts.join('\n'), isError: !!result.isError };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Plugin stopped'));
    }
    this.pending.clear();
    try {
      this.child.stdin.end();
    } catch {
      /* already gone */
    }
    const child = this.child;
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }, 1500).unref();
  }
}
