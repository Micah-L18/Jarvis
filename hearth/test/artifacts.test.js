import test from 'node:test';
import assert from 'node:assert/strict';
import { parseContent, indexArtifacts, compactHistory } from '../shared/artifacts.js';

test('splits a reply into text and an artifact', () => {
  const segs = parseContent('Here you go.\n<artifact id="todo" type="html" title="Todo app">\n<!doctype html><p>hi</p>\n</artifact>\nEnjoy!');
  assert.deepEqual(segs.map((s) => s.type), ['text', 'artifact', 'text']);
  assert.equal(segs[1].id, 'todo');
  assert.equal(segs[1].kind, 'html');
  assert.equal(segs[1].title, 'Todo app');
  assert.equal(segs[1].content, '<!doctype html><p>hi</p>');
  assert.equal(segs[1].complete, true);
});

test('an unclosed artifact is incomplete, and a half-written closing tag is hidden', () => {
  const [seg] = parseContent('<artifact id="a" type="code" language="python" title="A">\nprint(1)\n</artif', { streaming: true });
  assert.equal(seg.complete, false);
  assert.equal(seg.content, 'print(1)');
  assert.equal(seg.kind, 'code');
  assert.equal(seg.language, 'python');
});

test('a half-written opening tag is hidden while streaming', () => {
  assert.deepEqual(parseContent('Sure!\n<artif', { streaming: true }), [{ type: 'text', text: 'Sure!\n' }]);
  assert.deepEqual(parseContent('Sure!\n<artifact id="x" ty', { streaming: true }), [{ type: 'text', text: 'Sure!\n' }]);
  assert.equal(parseContent('a < b', { streaming: true })[0].text, 'a < b');
});

test('a code fence inside the tag is dropped', () => {
  const [seg] = parseContent('<artifact id="a" type="html" title="A">\n```html\n<p>x</p>\n```\n</artifact>');
  assert.equal(seg.content, '<p>x</p>');
});

test('a fenced whole page becomes an artifact; a fenced snippet stays text', () => {
  const page = parseContent('Done:\n```html\n<!DOCTYPE html>\n<html><head><title>My page</title></head><body></body></html>\n```\n');
  assert.equal(page[1].type, 'artifact');
  assert.equal(page[1].kind, 'html');
  assert.equal(page[1].title, 'My page');
  const snippet = parseContent('Use this:\n```html\n<b>bold</b>\n```\n');
  assert.equal(snippet.length, 1);
  assert.equal(snippet[0].type, 'text');
  const svg = parseContent('```svg\n<svg viewBox="0 0 1 1"></svg>\n```');
  assert.equal(svg[0].kind, 'svg');
});

test('a placeholder id copied from the instructions falls back to the title', () => {
  const [seg] = parseContent('<artifact id="a-short-name" type="html" title="Click Counter"><p></p></artifact>');
  assert.equal(seg.id, 'click-counter');
});

test('the same id across messages becomes numbered versions', () => {
  const messages = [
    { id: 'm1', role: 'assistant', content: '<artifact id="app" type="html" title="App">v1</artifact>' },
    { id: 'm2', role: 'user', content: 'make it blue' },
    { id: 'm3', role: 'assistant', content: '<artifact id="app" type="html" title="Blue app">v2</artifact>' },
  ];
  const { artifacts, segments } = indexArtifacts(messages);
  assert.equal(artifacts.get('app').versions.length, 2);
  assert.equal(artifacts.get('app').title, 'Blue app');
  assert.equal(segments.get('m1')[0].version, 1);
  assert.equal(segments.get('m3')[0].version, 2);

  const compact = compactHistory(messages);
  assert.ok(!compact[0].content.includes('v1'));
  assert.ok(compact[2].content.includes('v2'));
  assert.equal(messages[0].content.includes('v1'), true, 'the stored chat is untouched');
});
