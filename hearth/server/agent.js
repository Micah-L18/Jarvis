// One turn of conversation: send the chat to the model, stream the reply,
// run any tools it asks for, and repeat until it has nothing more to do.
import { newId } from './store.js';
import { buildSystemPrompt } from './prompt.js';
import { search, totalChars } from './knowledge.js';
import { compactHistory } from '../shared/artifacts.js';
import { KNOWLEDGE_BUDGET_SHARE } from './prompt.js';

const MAX_STEPS = 8;
const MAX_TOOL_TEXT = 20_000;

function toOllama(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'user') {
      let content = m.content || '';
      if (m.attachments?.length) {
        content = `${m.attachments.map((a) => `<file name="${a.name}">\n${a.text}\n</file>`).join('\n\n')}\n\n${content}`;
      }
      const msg = { role: 'user', content };
      if (m.images?.length) msg.images = m.images;
      out.push(msg);
    } else if (m.role === 'assistant') {
      if (!m.content && !m.toolCalls?.length) continue;
      const msg = { role: 'assistant', content: m.content || '' };
      if (m.toolCalls?.length) msg.tool_calls = m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments } }));
      out.push(msg);
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', content: m.content || '', tool_name: m.toolName });
    }
  }
  return out;
}

export class Agent {
  constructor({ store, ollama, plugins }) {
    this.store = store;
    this.ollama = ollama;
    this.plugins = plugins;
    this.runs = new Map();
  }

  isRunning(chatId) {
    return this.runs.has(chatId);
  }

  /** Listen to a running turn. The listener first gets whatever is in flight. */
  subscribe(chatId, listener) {
    const run = this.runs.get(chatId);
    if (!run) return null;
    if (run.live) listener({ type: 'message_start', message: run.live });
    if (run.approval) listener({ type: 'approval', ...run.approval.info });
    run.listeners.add(listener);
    return () => run.listeners.delete(listener);
  }

  stop(chatId) {
    this.runs.get(chatId)?.controller.abort();
  }

  stopAll() {
    for (const run of this.runs.values()) run.controller.abort();
  }

  answerApproval(chatId, approvalId, decision) {
    const run = this.runs.get(chatId);
    if (!run?.approval || run.approval.info.approvalId !== approvalId) return false;
    run.approval.resolve(decision);
    return true;
  }

  /** Begin a turn. Returns { done } — a promise that settles when the turn is over. */
  start(chat, { interactive = true } = {}) {
    if (this.runs.has(chat.id)) throw new Error('This chat is already generating');
    const run = { controller: new AbortController(), listeners: new Set(), live: null, approval: null };
    this.runs.set(chat.id, run);
    const emit = (event) => {
      for (const listener of run.listeners) {
        try {
          listener(event);
        } catch {
          /* a closed connection */
        }
      }
    };
    const done = (async () => {
      try {
        await this.loop(chat, run, emit, interactive);
      } catch (err) {
        if (!run.controller.signal.aborted) {
          const msg = { id: newId('msg'), role: 'assistant', content: '', error: err.message || String(err), createdAt: Date.now() };
          chat.messages.push(msg);
          this.store.saveChat(chat);
          emit({ type: 'message_end', message: msg });
        }
      } finally {
        run.live = null;
        this.runs.delete(chat.id);
        emit({ type: 'done' });
      }
    })();
    return { done };
  }

  async pickModel(chat) {
    const wanted = chat.model || this.store.settings.defaultModel;
    if (wanted) return wanted;
    const models = await this.ollama.models();
    if (!models.length) throw new Error('No models are installed in Ollama yet. Pull one first, for example: ollama pull qwen3');
    return models[0].name;
  }

  toolset(project, knowledgePartial) {
    const tools = [];
    if (this.store.settings.memoryEnabled) {
      tools.push({
        fn: 'remember',
        description: 'Save a lasting fact or preference about the user so you know it in future conversations.',
        parameters: { type: 'object', properties: { fact: { type: 'string', description: 'One short sentence, e.g. "Prefers metric units"' } }, required: ['fact'] },
        run: async (args) => {
          const item = this.store.addMemory(args.fact);
          return { text: item ? 'Saved.' : 'Nothing to save.', isError: !item };
        },
      });
    }
    if (project?.files.length && knowledgePartial) {
      tools.push({
        fn: 'search_knowledge',
        description: "Search this project's knowledge files and return the best matching excerpts.",
        parameters: { type: 'object', properties: { query: { type: 'string', description: 'Words to look for' } }, required: ['query'] },
        run: async (args) => {
          const hits = search(project.files, String(args.query || ''), { limit: 5 });
          return { text: hits.length ? hits.map((h) => `From ${h.file}:\n${h.text}`).join('\n\n---\n\n') : 'No matches.', isError: false };
        },
      });
    }
    for (const t of this.plugins.modelTools()) tools.push({ ...t, plugin: true });
    return tools;
  }

  async loop(chat, run, emit, interactive) {
    const { settings } = this.store;
    const signal = run.controller.signal;
    const model = await this.pickModel(chat);
    let caps;
    try {
      caps = await this.ollama.capabilities(model);
    } catch (err) {
      if (err.status === 404) throw new Error(`The model "${model}" is not installed in Ollama. Pull it with: ollama pull ${model}`);
      throw err;
    }
    const project = chat.projectId ? this.store.projects.get(chat.projectId) : null;
    const budget = Math.max(2000, Math.floor((settings.numCtx || 8192) * 4 * KNOWLEDGE_BUDGET_SHARE));
    const knowledgePartial = !!project && totalChars(project.files) > budget;
    const tools = caps.tools ? this.toolset(project, knowledgePartial) : [];
    const options = {};
    if (settings.numCtx) options.num_ctx = Number(settings.numCtx);
    if (settings.temperature !== null && settings.temperature !== '' && settings.temperature !== undefined) options.temperature = Number(settings.temperature);

    for (let step = 0; step < MAX_STEPS; step++) {
      const lastUser = [...chat.messages].reverse().find((m) => m.role === 'user');
      const system = buildSystemPrompt({ settings, model, project, memory: this.store.memory, query: lastUser?.content || '', toolNames: tools.map((t) => t.fn) });
      const history = compactHistory(chat.messages);
      // Models without vision reject images; leave them out rather than fail.
      const messages = [{ role: 'system', content: system.text }, ...toOllama(caps.vision ? history : history.map(({ images, ...m }) => m))];
      const msg = { id: newId('msg'), role: 'assistant', content: '', model, createdAt: Date.now() };
      run.live = msg;
      emit({ type: 'message_start', message: msg });
      const calls = [];
      try {
        const stream = this.ollama.chat({
          model,
          messages,
          signal,
          options,
          tools: tools.map((t) => ({ type: 'function', function: { name: t.fn, description: t.description, parameters: t.parameters } })),
        });
        for await (const part of stream) {
          const m = part.message || {};
          if (m.thinking) {
            msg.thinking = (msg.thinking || '') + m.thinking;
            emit({ type: 'delta', id: msg.id, thinking: m.thinking });
          }
          if (m.content) {
            msg.content += m.content;
            emit({ type: 'delta', id: msg.id, content: m.content });
          }
          for (const c of m.tool_calls || []) {
            let args = c.function?.arguments ?? {};
            if (typeof args === 'string') {
              try {
                args = JSON.parse(args);
              } catch {
                args = {};
              }
            }
            calls.push({ name: c.function?.name || '', arguments: args });
          }
          if (part.done) {
            msg.stats = {
              tokens: part.eval_count || 0,
              promptTokens: part.prompt_eval_count || 0,
              tokensPerSecond: part.eval_duration ? Math.round((part.eval_count / part.eval_duration) * 1e10) / 10 : 0,
              reason: part.done_reason || '',
            };
          }
        }
      } catch (err) {
        if (signal.aborted) msg.stopped = true;
        else msg.error = err.message || String(err);
      }
      if (signal.aborted) msg.stopped = true;
      if (calls.length && !msg.stopped && !msg.error) msg.toolCalls = calls;
      run.live = null;
      if (msg.content || msg.thinking || msg.toolCalls || msg.error) {
        chat.messages.push(msg);
        this.store.saveChat(chat);
      }
      emit({ type: 'message_end', message: msg });
      if (!msg.toolCalls) return;

      for (const call of msg.toolCalls) {
        let result;
        try {
          result = await this.execute(call, tools, { run, emit, interactive });
        } catch (err) {
          if (signal.aborted) return;
          result = { text: `The tool failed: ${err.message}`, isError: true };
        }
        const toolMsg = { id: newId('msg'), role: 'tool', toolName: call.name, content: String(result.text || '').slice(0, MAX_TOOL_TEXT) || '(no output)', isError: !!result.isError, createdAt: Date.now() };
        chat.messages.push(toolMsg);
        this.store.saveChat(chat);
        emit({ type: 'tool_result', message: toolMsg });
        if (signal.aborted) return;
      }
    }
    const note = { id: newId('msg'), role: 'assistant', content: '', error: `Stopped after ${MAX_STEPS} rounds of tool use without a final answer.`, createdAt: Date.now() };
    chat.messages.push(note);
    this.store.saveChat(chat);
    emit({ type: 'message_end', message: note });
  }

  async execute(call, tools, { run, emit, interactive }) {
    const tool = tools.find((t) => t.fn === call.name);
    if (!tool) return { text: `There is no tool named "${call.name}". Available tools: ${tools.map((t) => t.fn).join(', ') || 'none'}.`, isError: true };
    if (!tool.plugin) return tool.run(call.arguments || {});

    const policy = this.plugins.find(tool.pluginId)?.toolPolicy[tool.toolName] || 'ask';
    if (policy === 'off') return { text: 'The user has turned this tool off.', isError: true };
    if (policy !== 'allow') {
      if (!interactive) {
        return { text: 'This tool needs the user to approve it and nobody is here to do that (this is a scheduled run). The user can set it to "Always allow" under Plugins.', isError: true };
      }
      const decision = await this.askApproval(run, emit, { approvalId: newId('appr'), plugin: tool.pluginName, tool: tool.toolName, description: tool.description, arguments: call.arguments || {} });
      if (decision.always) this.plugins.setPolicy(tool.pluginId, tool.toolName, 'allow');
      if (!decision.allow) return { text: 'The user declined this tool call.', isError: true };
    }
    return this.plugins.call(tool.pluginId, tool.toolName, call.arguments || {});
  }

  askApproval(run, emit, info) {
    return new Promise((resolve, reject) => {
      const signal = run.controller.signal;
      const onAbort = () => {
        run.approval = null;
        reject(new Error('Stopped'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      run.approval = {
        info,
        resolve: (decision) => {
          signal.removeEventListener('abort', onAbort);
          run.approval = null;
          emit({ type: 'approval_done', approvalId: info.approvalId });
          resolve(decision || { allow: false });
        },
      };
      emit({ type: 'approval', ...info });
    });
  }
}
