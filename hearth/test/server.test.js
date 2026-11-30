import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../server/index.js';
import { McpClient } from '../server/mcp.js';
import { fakeOllama, say, call } from './fixtures/fake-ollama.mjs';

const FAKE_MCP = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-mcp.mjs');
const json = { 'content-type': 'application/json' };

async function setup(t, script, options) {
  const ollama = await fakeOllama(script, options);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-test-'));
  const app = await start({ port: 0, dataDir, ollamaUrl: ollama.url, schedulerTickMs: 3_600_000 });
  t.after(async () => {
    await app.close();
    await ollama.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const req = async (method, url, body) => {
    const res = await fetch(app.url + url, { method, headers: body ? json : undefined, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  /** Send a message and collect the stream; `onEvent` may react mid-stream. */
  const sendMessage = async (chatId, content, onEvent) => {
    const res = await fetch(`${app.url}/api/chats/${chatId}/messages`, { method: 'POST', headers: json, body: JSON.stringify({ content }) });
    assert.equal(res.status, 200);
    const events = [];
    let buffer = '';
    for await (const chunk of res.body) {
      buffer += Buffer.from(chunk).toString();
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const event = JSON.parse(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        events.push(event);
        await onEvent?.(event);
      }
    }
    return events;
  };
  return { app, ollama, req, sendMessage };
}

test('a message streams back, is saved, and titles the chat', async (t) => {
  const { req, sendMessage, ollama } = await setup(t, () => say('Hello there, friend.'));
  const chat = (await req('POST', '/api/chats', {})).body;
  const events = await sendMessage(chat.id, 'Say hello');
  assert.equal(events.filter((e) => e.type === 'delta').map((e) => e.content).join(''), 'Hello there, friend.');
  assert.equal(events.at(-1).type, 'done');
  const saved = (await req('GET', `/api/chats/${chat.id}`)).body;
  assert.equal(saved.title, 'Say hello');
  assert.deepEqual(saved.messages.map((m) => m.role), ['user', 'assistant']);
  assert.equal(saved.messages[1].content, 'Hello there, friend.');
  assert.equal(saved.messages[1].stats.tokensPerSecond, 10);
  assert.equal(ollama.requests[0].messages[0].role, 'system');
  assert.equal(ollama.requests[0].options.num_ctx, 8192);
});

test('project instructions, knowledge and memory reach the model', async (t) => {
  const { req, sendMessage, ollama } = await setup(t, () => say('ok'));
  const project = (await req('POST', '/api/projects', { name: 'Garden' })).body;
  await req('PATCH', `/api/projects/${project.id}`, { instructions: 'Always answer like a gardener.' });
  await req('POST', `/api/projects/${project.id}/files`, { name: 'beds.md', text: 'Bed 3 has the tomatoes.' });
  await req('POST', '/api/memory', { text: 'Lives in zone 7' });
  const chat = (await req('POST', '/api/chats', { projectId: project.id })).body;
  await sendMessage(chat.id, 'Where are the tomatoes?');
  const system = ollama.requests[0].messages[0].content;
  assert.match(system, /Always answer like a gardener/);
  assert.match(system, /Bed 3 has the tomatoes/);
  assert.match(system, /Lives in zone 7/);
  assert.match(system, /<artifact/);
  assert.equal((await req('GET', '/api/state')).body.projects[0].files[0].text, undefined, 'file bodies stay out of the summary');
});

test('artifacts are served on a locked-down page', async (t) => {
  const { app, req, sendMessage } = await setup(t, () => say('<artifact id="page" type="html" title="Page"><!doctype html><html><body><script>1</script></body></html></artifact>'));
  const chat = (await req('POST', '/api/chats', {})).body;
  await sendMessage(chat.id, 'make a page');
  const res = await fetch(`${app.url}/artifact/${chat.id}/page/1`);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /sandbox allow-scripts/);
  assert.match(csp, /default-src 'none'/);
  assert.doesNotMatch(csp, /cdnjs/);
  assert.match(await res.text(), /<script>1<\/script>/);
  assert.equal((await fetch(`${app.url}/artifact/${chat.id}/page/2`)).status, 404);
});

test('requests from other sites are refused', async (t) => {
  const { app } = await setup(t, () => say('ok'));
  const evil = await fetch(`${app.url}/api/chats`, { method: 'POST', headers: { ...json, origin: 'https://evil.example' }, body: '{}' });
  assert.equal(evil.status, 403);
  const form = await fetch(`${app.url}/api/chats`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(form.status, 415);
  const traversal = await fetch(`${app.url}/..%2f..%2fpackage.json`);
  assert.equal(traversal.status, 404);
});

test('a plugin tool waits for approval, runs, and its result goes back to the model', async (t) => {
  const { app, req, sendMessage, ollama } = await setup(t, (body, n) => (n === 1 ? call('calc__add', { a: 2, b: 40 }) : say('The answer is 42.')));
  const { body: plugin } = await req('POST', '/api/plugins', { name: 'Calc', command: process.execPath, args: [FAKE_MCP] });
  const described = (await req('GET', '/api/state')).body.plugins[0];
  assert.equal(described.state, 'connected');
  assert.deepEqual(described.tools.map((x) => x.name), ['add', 'weather']);

  const chat = (await req('POST', '/api/chats', {})).body;
  let asked = 0;
  const events = await sendMessage(chat.id, 'What is 2 + 40?', async (event) => {
    if (event.type !== 'approval') return;
    asked++;
    assert.equal(event.plugin, 'Calc');
    assert.equal(event.tool, 'add');
    await req('POST', `/api/chats/${chat.id}/approvals/${event.approvalId}`, { allow: true, always: true });
  });
  assert.equal(asked, 1);
  assert.equal(events.find((e) => e.type === 'tool_result').message.content, '42');
  assert.deepEqual(ollama.requests[0].tools.map((x) => x.function.name).sort(), ['calc__add', 'calc__weather', 'remember']);
  const second = ollama.requests[1].messages;
  assert.deepEqual(second.at(-1), { role: 'tool', content: '42', tool_name: 'calc__add' });
  assert.equal(second.at(-2).tool_calls[0].function.name, 'calc__add');
  assert.equal(app.store.plugins.find((p) => p.id === plugin.id).toolPolicy.add, 'allow', '"always allow" is remembered');

  // Declining tells the model so instead of running the tool.
  const chat2 = (await req('POST', '/api/chats', {})).body;
  ollama.requests.length = 0;
  let n = 0;
  const { sendMessage: again } = { sendMessage };
  app.store.plugins[0].toolPolicy.add = 'ask';
  const events2 = await again(chat2.id, 'again', async (event) => {
    if (event.type === 'approval') await req('POST', `/api/chats/${chat2.id}/approvals/${event.approvalId}`, { allow: false });
    n++;
  });
  assert.ok(n > 0);
  assert.match(events2.find((e) => e.type === 'tool_result').message.content, /declined/);
});

test('a model without tool support is not offered tools', async (t) => {
  const { req, sendMessage, ollama } = await setup(t, () => say('plain'), { capabilities: ['completion'] });
  const chat = (await req('POST', '/api/chats', {})).body;
  await sendMessage(chat.id, 'hi');
  assert.equal(ollama.requests[0].tools, undefined);
});

test('a schedule runs unattended into a new unread chat, and cannot use tools that need approval', async (t) => {
  const { app, req, ollama } = await setup(t, (body, n) => (n === 1 ? call('calc__add', { a: 1, b: 1 }) : say('Done.')));
  await req('POST', '/api/plugins', { name: 'Calc', command: process.execPath, args: [FAKE_MCP] });
  const bad = await req('POST', '/api/schedules', { name: 'x', prompt: 'y', cron: 'nonsense' });
  assert.equal(bad.status, 400);
  assert.equal(app.store.schedules.length, 0);
  const { body: schedule } = await req('POST', '/api/schedules', { name: 'Briefing', prompt: 'Add one and one', cron: '0 9 * * *' });
  assert.ok(schedule.nextRunAt > Date.now());
  await req('POST', `/api/schedules/${schedule.id}/run`, {});
  await app.scheduler.queue;
  const state = (await req('GET', '/api/state')).body;
  const run = state.chats.find((c) => c.scheduleId === schedule.id);
  assert.ok(run.unread);
  assert.match(run.title, /^Briefing · /);
  assert.equal(state.schedules[0].lastStatus, 'ok');
  const chat = (await req('GET', `/api/chats/${run.id}`)).body;
  assert.deepEqual(chat.messages.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant']);
  assert.match(chat.messages[2].content, /scheduled run/);
  assert.equal(ollama.requests.length, 2);
  assert.equal((await req('GET', '/api/state')).body.chats.find((c) => c.id === run.id).unread, false, 'opening it marks it read');
});

test('a missing model and an unreachable Ollama are explained', async (t) => {
  const { app, req, sendMessage } = await setup(t, () => say('x'));
  const chat = (await req('POST', '/api/chats', { model: 'nope:latest' })).body;
  const events = await sendMessage(chat.id, 'hi');
  assert.match(events.find((e) => e.type === 'message_end').message.error, /ollama pull nope:latest/);
  app.store.settings.ollamaUrl = 'http://127.0.0.1:1';
  const models = await req('GET', '/api/models');
  assert.equal(models.body.ok, true, 'the --ollama flag wins over the saved address');
});

test('the MCP client reports a command that does not exist', async () => {
  const client = new McpClient({ command: 'definitely-not-a-real-command-xyz' });
  await assert.rejects(client.connect(), /Command not found/);
  const real = new McpClient({ command: process.execPath, args: [FAKE_MCP] });
  await real.connect();
  assert.deepEqual(await real.callTool('weather', { city: 'Oslo' }), { text: 'It is 18°C and raining lightly in Oslo.', isError: false });
  real.close();
});
