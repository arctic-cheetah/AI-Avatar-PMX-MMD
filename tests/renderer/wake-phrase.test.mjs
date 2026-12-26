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

test('calling her name on its own wakes her', () => {
  for (const text of ['Yidhari!', 'Yidhari.', 'Yidhari?', 'Yidhari', 'yidhari!', ' Yidhari! ']) {
    assert.deepEqual(woke(text), { address: null, request: '' }, text);
  }
});

test('her name, then punctuation, then words, is a call with a request', () => {
  assert.deepEqual(woke('Yidhari, run the tests.'), { address: null, request: 'run the tests.' });
  assert.deepEqual(woke('Yidhari! Are you there?'), { address: null, request: 'Are you there?' });
});

test('her name with an address wakes her without a greeting', () => {
  assert.deepEqual(woke('Yidhari-57!'), { address: '57', request: '' });
  assert.deepEqual(woke('Yidhari fifty-seven, status?'), { address: '57', request: 'status?' });
  assert.deepEqual(woke('Yidhari #352'), { address: '352', request: '' });
});

test('a sentence that starts with her name but does not call her does not wake her', () => {
  // Without a greeting, the name must stand alone: punctuation or an address follows it.
  for (const text of ['Yidhari avatar is cute', 'Yidhari is sleeping', "Yidhari's voice", 'Yidhari-chan is here']) {
    assert.equal(woke(text), null, text);
  }
});

test('an honorific after her name is part of the name, not the request', () => {
  assert.deepEqual(woke('Hi Yidhari-chan!'), { address: null, request: '' });
  assert.deepEqual(woke('Yidhari-chan!'), { address: null, request: '' });
  assert.deepEqual(woke('Ohayou, Yidhari-san. Coffee?'), { address: null, request: 'Coffee?' });
  assert.deepEqual(woke('Yidhari chan, are you there?'), { address: null, request: 'are you there?' });
});

test('a possessive is not a call', () => {
  assert.equal(woke("Hi, Yidhari's here"), null);
  assert.equal(woke('Hey Yidhari’s voice is lovely'), null);
});

test('her name later in a sentence does not wake her', () => {
  for (const text of ['Say hi to Yidhari.', 'I told Yidhari hi', 'We should ask Yidhari later',
    'The Yidhari avatar is cute', 'Hey, ask Yidhari!']) {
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

// #355 review: edge cases found before the matcher meets the live mic.
test('words that name Object properties are never read as numbers', () => {
  assert.deepEqual(woke('Hi Yidhari constructor is broken'), { address: null, request: 'constructor is broken' });
  assert.deepEqual(woke('Hi Yidhari constructor hundred'), { address: null, request: 'constructor hundred' });
  assert.deepEqual(woke('Hi Yidhari toString hasOwnProperty'), { address: null, request: 'toString hasOwnProperty' });
});

test('a possessive after a greeting is not a call', () => {
  assert.equal(woke("Hey, Yidhari's back!"), null);
  assert.equal(woke("Hey Yidhari's avatar is cool"), null);
});

test('a spoken number inside a longer word is not an address', () => {
  assert.deepEqual(woke('Hi Yidhari twenty-first century'), { address: null, request: 'twenty-first century' });
  assert.deepEqual(woke('Hi Yidhari fifty-fifty chance'), { address: null, request: 'fifty-fifty chance' });
  assert.deepEqual(woke("Hi Yidhari ten's place"), { address: null, request: "ten's place" });
  assert.deepEqual(woke('Hi Yidhari ten2'), { address: null, request: 'ten2' });
});

test('times, percentages, fractions, ranges and zero are not addresses', () => {
  for (const request of ['0 errors', '10:30 meeting', '50% done', '2-3 minutes', '3/4 done', '3.5 seconds', '1234567']) {
    assert.deepEqual(woke(`Hi Yidhari ${request}`), { address: null, request }, request);
  }
});

test('single digits and the largest addresses still work', () => {
  assert.deepEqual(woke('Hi Yidhari-5'), { address: '5', request: '' });
  assert.deepEqual(woke('Hi Yidhari 999'), { address: '999', request: '' });
  assert.deepEqual(woke('Hi Yidhari 999999'), { address: '999999', request: '' });
});

test('hundreds spoken without "hundred" address a ticket', () => {
  assert.deepEqual(woke('Hi Yidhari three fifty-two'), { address: '352', request: '' });
  assert.deepEqual(woke('Hi Yidhari three fifty two, status?'), { address: '352', request: 'status?' });
  assert.deepEqual(woke('Hi Yidhari three twelve'), { address: '312', request: '' });
  assert.deepEqual(woke('Hi Yidhari three fifty'), { address: '350', request: '' });
});

test('Whisper quotes, a leading ellipsis and an en dash do not hide the wake phrase', () => {
  assert.deepEqual(woke('...Hi Yidhari!'), { address: null, request: '' });
  assert.deepEqual(woke('… Hi Yidhari!'), { address: null, request: '' });
  assert.deepEqual(woke('"Hi Yidhari!"'), { address: null, request: '' });
  assert.deepEqual(woke('“Yidhari!”'), { address: null, request: '' });
  assert.deepEqual(woke('Hi Yidhari–57'), { address: '57', request: '' });
});

// #352 F5: what base.en wrote for Kokoro wake clips (2026-12-26).
test('ohayou as Whisper writes it, and a leading "oh", still wake her', () => {
  for (const text of ['Ohayu Yidhari.', 'Ohayu, Yidhari.', 'Ohaiyo Yidhari!', 'Oh hey Yidhari.', 'Oh, hey Yidhari.',
    'Oh hi, Yidhari!', 'Oh, Yidhari.']) {
    assert.deepEqual(woke(text), { address: null, request: '' }, text);
  }
});

test('"oh" on its own is not a greeting for a mention', () => {
  assert.equal(woke('Oh, Yidhari is sleeping'), null);
  assert.equal(woke('Oh no'), null);
});

test('a stray possessive at the very end is still a call after a greeting', () => {
  assert.deepEqual(woke("Hi Yidhari's."), { address: null, request: '' });
  assert.equal(woke("Hi Yidhari's back!"), null);
});

test('her nickname Idhari wakes her like her name, for accents that drop the "y"', () => {
  for (const text of ['Hi Idhari!', 'hey idhari', 'Ohayou, Idhari.', 'Idhari!', 'Idhari-chan!']) {
    assert.deepEqual(woke(text), { address: null, request: '' }, text);
  }
  assert.deepEqual(woke('Idhari, run the tests.'), { address: null, request: 'run the tests.' });
  assert.deepEqual(woke('Hi Idhari fifty-three, status?'), { address: '53', request: 'status?' });
  assert.deepEqual(woke('Idhari-57'), { address: '57', request: '' });
});

test('words near her nickname never wake her', () => {
  for (const text of ['Hi Hidari!', 'Hidari.', 'Hi Idharia', 'Idhari is sleeping', 'Hi Iidhari', 'Hi Kidhari']) {
    assert.equal(woke(text), null, text);
  }
});

test('a bare possessive answers "whose?" and does not wake her (#361 review)', () => {
  for (const text of ["Yidhari's.", "Yidhari's!", 'Yidhari’s', "Oh, Yidhari's.", "Idhari's."]) assert.equal(woke(text), null, text);
});
