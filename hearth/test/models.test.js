import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start } from '../server/index.js';
import { present, cleanMeta, parameterCount, CATALOG, MODEL_NAME_RE } from '../server/models.js';
import { fakeOllama, say } from './fixtures/fake-ollama.mjs';

test('models get a tier and description from their size, unless you name them', () => {
  assert.equal(Math.round(parameterCount('8.2B')), 8.2e9);
  assert.equal(Math.round(parameterCount('134.52M')), 134.52e6);
  assert.equal(parameterCount('lots'), 0);
  assert.equal(present({ name: 'tiny:latest', parameters: '2.0B' }).tier, 'Quick');
  assert.equal(present({ name: 'tiny:latest', parameters: '2.0B' }).label, 'tiny');
  assert.equal(present({ name: 'mid:8b', parameters: '8.2B' }).tier, 'Balanced');
  assert.equal(present({ name: 'big:30b', parameters: '30.5B' }).tier, 'Deep');
  assert.equal(present({ name: 'odd', parameters: '' }).description, 'A local model.');
  const named = present({ name: 'big:30b', parameters: '30.5B' }, { label: ' Deep thinker ', description: 'For the hard stuff', hidden: true });
  assert.deepEqual([named.label, named.description, named.hidden, named.renamed], ['Deep thinker', 'For the hard stuff', true, true]);
});

test('saved model settings are cleaned', () => {
  assert.deepEqual(cleanMeta({ 'qwen3:8b': { label: ' Daily ', description: '', hidden: false, extra: 1 }, 'bad name!': { label: 'x' }, 'x:1': null, 'y:1': { hidden: 1 } }), { 'qwen3:8b': { label: 'Daily' }, 'y:1': { hidden: true } });
  assert.deepEqual(cleanMeta('nope'), {});
  assert.ok(CATALOG.every((c) => MODEL_NAME_RE.test(c.name) && c.label && c.blurb && c.download));
});

test('the model list carries names, hides installed suggestions, and supports download and delete', async (t) => {
  const ollama = await fakeOllama(() => say('ok'), { models: ['mid:8b', 'qwen3:4b'] });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-test-'));
  const app = await start({ port: 0, dataDir, ollamaUrl: ollama.url, schedulerTickMs: 3_600_000 });
  t.after(async () => {
    await app.close();
    await ollama.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const req = async (method, url, body) => {
    const res = await fetch(app.url + url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, lines: text.trim().split('\n').map((l) => JSON.parse(l)) };
  };

  await req('PATCH', '/api/settings', { defaultModel: 'mid:8b', models: { 'mid:8b': { label: 'Everyday', hidden: false }, '../evil': { label: 'x' } } });
  assert.deepEqual(app.store.settings.models, { 'mid:8b': { label: 'Everyday' } });
  let list = (await req('GET', '/api/models')).lines[0];
  assert.deepEqual(list.models.map((m) => [m.name, m.label, m.tier]), [['mid:8b', 'Everyday', 'Balanced'], ['qwen3:4b', 'qwen3:4b', 'Quick']]);
  assert.ok(!list.catalog.some((c) => c.name === 'qwen3:4b'), 'an installed model is not suggested again');
  assert.ok(list.catalog.some((c) => c.name === 'qwen3:8b'));

  const pull = await req('POST', '/api/models/pull', { name: 'big:30b' });
  assert.deepEqual(pull.lines.at(-1), { done: true });
  assert.deepEqual(pull.lines.at(-3), { status: 'pulling bbb', total: 400, completed: 400 });
  assert.deepEqual(pull.lines[3], { status: 'pulling bbb', total: 400, completed: 350 }, 'progress adds the files up');
  assert.match((await req('POST', '/api/models/pull', { name: 'missing:1b' })).lines.at(-1).error, /no model called "missing:1b"/);
  assert.equal((await req('POST', '/api/models/pull', { name: 'rm -rf /' })).status, 400);

  list = (await req('GET', '/api/models')).lines[0];
  assert.equal(list.models.find((m) => m.name === 'big:30b').tier, 'Deep');

  assert.equal((await req('DELETE', '/api/models', { name: 'mid:8b' })).status, 200);
  assert.deepEqual(app.store.settings.models, {});
  assert.equal(app.store.settings.defaultModel, '', 'a deleted default is forgotten');
  assert.equal((await req('DELETE', '/api/models', { name: 'mid:8b' })).status, 404);
});
