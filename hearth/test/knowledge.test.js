import test from 'node:test';
import assert from 'node:assert/strict';
import { search, knowledgeForPrompt, chunkText } from '../server/knowledge.js';

const files = [
  { name: 'pets.md', text: 'Our cat is called Biscuit. She is a tabby.\n\nThe dog, Waffle, is a corgi who loves the beach.' },
  { name: 'recipes.md', text: 'Pancakes need flour, eggs and milk.\n\nFor waffles, add melted butter and a little sugar.' },
];

test('search ranks the matching file first', () => {
  const hits = search(files, 'what breed is the dog?');
  assert.equal(hits[0].file, 'pets.md');
  assert.equal(search(files, 'zzz qqq').length, 0);
});

test('small knowledge is included whole; large knowledge is excerpted', () => {
  const whole = knowledgeForPrompt(files, 'anything', 10_000);
  assert.equal(whole.partial, false);
  assert.ok(whole.text.includes('Biscuit') && whole.text.includes('Pancakes'));

  const big = [{ name: 'log.txt', text: Array.from({ length: 200 }, (_, i) => `Entry ${i}: nothing happened on day ${i}.`).join('\n\n') }, { name: 'secret.txt', text: 'The launch code is PINEAPPLE.' }];
  const part = knowledgeForPrompt(big, 'what is the launch code', 1500);
  assert.equal(part.partial, true);
  assert.ok(part.text.includes('PINEAPPLE'));
  assert.ok(part.text.length < 2500);
});

test('long paragraphs are split', () => {
  assert.ok(chunkText('x'.repeat(5000), 1200).every((c) => c.length <= 1200));
});
