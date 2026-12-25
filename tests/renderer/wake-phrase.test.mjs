import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchWake } from '../../renderer/wake-phrase.js';

const woke = (text) => matchWake(text);

test('a greeting word and her name wake her, with no request', () => {
  for (const text of ['Hi Yidhari!', 'Hi, Yidhari.', 'hey yidhari', 'Hello Yidhari?', 'Hiya Yidhari!',
    'Ohayou Yidhari!', 'Ohayo, Yidhari.', 'Ohayō Yidhari', 'Ohayou gozaimasu, Yidhari!', 'Konnichiwa Yidhari']) {
    assert.deepEqual(woke(text), { address: null, request: '' }, text);
  }
});

test('words after her name are the request, without the joining punctuation', () => {
  assert.deepEqual(woke("Hi Yidhari, what's the time?"), { address: null, request: "what's the time?" });
  assert.deepEqual(woke('Hey Yidhari. Run the tests please.'), { address: null, request: 'Run the tests please.' });
  assert.deepEqual(woke('Hi Yidhari! How are you?'), { address: null, request: 'How are you?' });
  assert.deepEqual(woke('Hi Yidhari how are you'), { address: null, request: 'how are you' });
});

test('a number joined to her name addresses a sister by ticket', () => {
  assert.deepEqual(woke('Hi Yidhari-57!'), { address: '57', request: '' });
  assert.deepEqual(woke('Hi Yidhari 57, how is it going?'), { address: '57', request: 'how is it going?' });
  assert.deepEqual(woke('Hey Yidhari #352.'), { address: '352', request: '' });
  assert.deepEqual(woke('Hi Yidhari fifty-seven!'), { address: '57', request: '' });
  assert.deepEqual(woke('Hi Yidhari fifty seven, status?'), { address: '57', request: 'status?' });
  assert.deepEqual(woke('Hi Yidhari three hundred fifty-two'), { address: '352', request: '' });
  assert.deepEqual(woke('Hi Yidhari three hundred and fifty two'), { address: '352', request: '' });
  assert.deepEqual(woke('Hi Yidhari twelve'), { address: '12', request: '' });
});

test('a number after a comma is part of the request, not an address', () => {
  assert.deepEqual(woke('Hi Yidhari, 57 tests failed.'), { address: null, request: '57 tests failed.' });
  assert.deepEqual(woke('Hi Yidhari. Fifty tests passed.'), { address: null, request: 'Fifty tests passed.' });
});

test('a number word that starts a request is not an address', () => {
  // "one" alone reads as a request word; only clear numbers count.
  assert.deepEqual(woke('Hi Yidhari one more thing'), { address: null, request: 'one more thing' });
});

test('her name without a greeting at the start does not wake her', () => {
  for (const text of ['Yidhari', 'Yidhari, run the tests.', 'Say hi to Yidhari.', 'I told Yidhari hi',
    'We should ask Yidhari later', 'The Yidhari avatar is cute']) {
    assert.equal(woke(text), null, text);
  }
});

test('near words and other names never wake her', () => {
  for (const text of ['Hi, yet, hurry.', 'Hi Yiddish', 'Hey Yidharis', 'Hi Yidharia', 'Hello there',
    'Hi', 'High Yidhari', 'Hiyidhari']) {
    assert.equal(woke(text), null, text);
  }
});

test('non-text and empty input never wakes her', () => {
  for (const text of [undefined, null, 42, {}, '', '   ', '!!!']) assert.equal(woke(text), null);
});

test('spacing is normalised and the request keeps its own wording', () => {
  assert.deepEqual(woke('  Hi   Yidhari ,   open   PR  354  '), { address: null, request: 'open PR 354' });
});
