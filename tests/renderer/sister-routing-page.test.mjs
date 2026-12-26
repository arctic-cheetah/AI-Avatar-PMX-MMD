// #353 R4b: routing on the page: the To picker, @57, voice addresses, statuses and sister labels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectBridge } from '../../renderer/bridge-client.js';
import { installPage } from './fake-dom.mjs';

const CATALOG = { attentive: {}, 'soft-smile': {}, neutral: {} };
const A = 'a'.repeat(16);
const B = 'b'.repeat(16);
const SISTER_A = { session: A, label: 'Yidhari Claude Code · feat/352-x', ticket: '352', source: 'Claude Code', adapter: 'channel' };
const SISTER_B = { session: B, label: 'Yidhari Codex · feat/353-y', ticket: '353', source: 'Codex', adapter: 'paseo' };

function open(t) {
  const page = installPage(t);
  let live = null;
  connectBridge({
    catalog: CATALOG, onStart() {}, onFinish() {}, onExpression() {}, onText() {}, onSpeak() {},
    voiceAvailable: () => true,
    createLiveTalk: (deps) => { live = deps; return { state: 'off', start: async () => {}, stop() {}, setSpeaking() {} }; },
  });
  page.socket.onopen();
  const frames = () => page.sent.map((frame) => JSON.parse(frame));
  const routes = () => frames().filter((frame) => frame.type === 'route');
  const input = page.nodes.get('#chat-input');
  const picker = page.nodes.get('#chat-to');
  const status = page.nodes.get('#bridge-status');
  const type = (text) => { input.value = text; page.nodes.get('#chat-bar').emit('submit'); };
  const lines = () => [...page.log().children];
  return { page, frames, routes, input, picker, status, type, lines, live: () => live };
}

test('the picker is hidden until a sister listens, then lists Chat, Auto and each sister', (t) => {
  const { page, picker } = open(t);
  assert.equal(picker.hidden, true);
  page.receive({ type: 'sisters', chat: true, sisters: [SISTER_A, SISTER_B] });
  assert.equal(picker.hidden, false);
  const options = [...picker.children].map((option) => [option.value, option.textContent]);
  assert.deepEqual(options.map(([value]) => value), ['chat', 'auto', A, B]);
  assert.match(options[2][1], /Yidhari Claude Code · feat\/352-x/);
  assert.equal(picker.value, 'chat', 'with a chat LLM, chat stays the default');
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
  assert.deepEqual([...picker.children].map((option) => option.value), ['auto', A]);
  assert.equal(picker.value, 'auto', 'agent-only mode defaults to Auto');
  page.receive({ type: 'sisters', chat: false, sisters: [] });
  assert.equal(picker.hidden, true);
});

test('a picked sister stays picked when the list is refreshed', (t) => {
  const { page, picker } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A, SISTER_B] });
  picker.value = B;
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_B, SISTER_A] });
  assert.equal(picker.value, B);
});

test('typing @353 routes the rest of the message to that ticket and shows your words', (t) => {
  const { page, routes, type, lines, frames } = open(t);
  page.receive({ type: 'sisters', chat: true, sisters: [SISTER_A, SISTER_B] });
  type('@353 please run the tests');
  assert.deepEqual(routes().map(({ ref, ...rest }) => rest),
    [{ type: 'route', text: 'please run the tests', via: 'typed', address: '353' }]);
  assert.equal(lines().at(-1).children[1].textContent, '@353 please run the tests');
  assert.equal(frames().filter((frame) => frame.type === 'start').length, 0, 'the chat LLM is not asked');
});

test('Auto routes an unaddressed message in agent-only mode, and Chat keeps it in the chat', (t) => {
  const { page, routes, type, picker, frames } = open(t);
  page.receive({ type: 'sisters', chat: true, sisters: [SISTER_A] });
  type('hello chat');
  assert.equal(routes().length, 0);
  assert.equal(frames().filter((frame) => frame.type === 'start').length, 1);
  page.receive({ type: 'end' });
  picker.value = 'auto';
  type('hello sisters');
  assert.deepEqual(routes().map(({ text, pinned }) => [text, pinned]), [['hello sisters', undefined]]);
  picker.value = A;
  type('just you');
  assert.equal(routes().at(-1).pinned, A);
});

test('a routed reply shows its status, and an undelivered message comes back to the box', (t) => {
  const { page, routes, type, input, status } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A, SISTER_B] });
  type('@353 hi');
  page.receive({ type: 'routed', ref: routes()[0].ref, result: 'queued', label: SISTER_B.label, session: B, adapter: 'paseo' });
  assert.equal(status.textContent, `Queued for ${SISTER_B.label} · after her current turn`);
  assert.equal(input.value, '');
  type('which one?');
  page.receive({ type: 'routed', ref: routes()[1].ref, result: 'choose', sisters: [SISTER_A, SISTER_B] });
  assert.equal(status.textContent, `Which of me? ${SISTER_A.label}, ${SISTER_B.label} · pick one in To and press Send`);
  assert.equal(input.value, 'which one?');
});

test('a reply for an unknown ref changes nothing', (t) => {
  const { page, status } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
  const before = status.textContent;
  page.receive({ type: 'routed', ref: 'zzz', result: 'sent', label: 'x', session: A });
  assert.equal(status.textContent, before);
});

test('"Yidhari fifty-three, …" by voice goes to that ticket with your full words', (t) => {
  const { page, routes, live } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A, SISTER_B] });
  live().onMessage({ text: 'Yidhari 353, how is it going?', request: 'how is it going?', address: '353' });
  assert.deepEqual(routes().map(({ ref, ...rest }) => rest),
    [{ type: 'route', text: 'Yidhari 353, how is it going?', via: 'voice', address: '353' }]);
});

test('an open ask still takes a message that names nobody', (t) => {
  const { page, routes, type, frames } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
  page.receive({ type: 'agent', kind: 'ask', source: 'Claude Code', id: 'abc123', text: 'Commit?' });
  type('yes');
  assert.equal(routes().length, 0);
  assert.deepEqual(frames().filter((frame) => frame.type === 'answer').map((frame) => frame.text), ['yes']);
});

test('a sister\'s bubble shows her label', (t) => {
  const { page, lines } = open(t);
  page.receive({ type: 'agent', kind: 'say', source: 'Claude Code', label: 'Yidhari Claude Code · feat/353-registry', text: 'Hi!' });
  assert.equal(lines().at(-1).children[0].textContent, 'Yidhari Claude Code · feat/353-registry');
  page.receive({ type: 'agent', kind: 'say', source: 'Codex', text: 'Hello' });
  assert.equal(lines().at(-1).children[0].textContent, 'Yidhari · for Codex');
});

test('#372: declaring approval is off by default and shows only while a sister listens', (t) => {
  const { page, routes, type } = open(t);
  const row = page.nodes.get('#chat-approval');
  const box = page.nodes.get('#chat-approve');
  assert.equal(row.hidden, true);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
  assert.equal(row.hidden, false);
  assert.equal(box.checked, false);
  type('hi');
  assert.equal(routes().at(-1).approval, undefined);
});

test('#372: with approval declared, routed messages say so, and the note setting is sent', (t) => {
  const { page, routes, type, status } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
  const box = page.nodes.get('#chat-approve');
  box.checked = true;
  box.emit('change');
  assert.match(status.textContent, /Approvals on/);
  assert.ok(page.nodes.get('#chat-bar').classList.contains('approving'));
  type('yes, open the PR');
  assert.equal(routes().at(-1).approval, true);
  assert.equal(routes().at(-1).note, undefined, 'once, then a tag, is the default');
  const note = page.nodes.get('#chat-note');
  note.value = 'every';
  note.emit('change');
  type('again');
  assert.equal(routes().at(-1).note, 'every');
});

test('#372: New chat switches approval off again', (t) => {
  const { page, routes, type } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
  const box = page.nodes.get('#chat-approve');
  box.checked = true;
  box.emit('change');
  page.receive({ type: 'reset' });
  assert.equal(box.checked, false);
  assert.ok(!page.nodes.get('#chat-bar').classList.contains('approving'));
  type('hi');
  assert.equal(routes().at(-1).approval, undefined);
});

// Review follow-ups on #369 and #373.
const C = 'c'.repeat(16);
const KEYED = { session: C, label: 'Yidhari Codex · alice/ops-353-z', ticket: 'OPS-353', source: 'Codex', adapter: 'paseo' };

test('a picked sister who leaves stays picked as gone, so nothing goes to another sister', (t) => {
  const { page, picker, routes, type, status, input } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A, SISTER_B] });
  picker.value = B;
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
  assert.equal(picker.value, B);
  assert.match([...picker.children].at(-1).textContent, /^⚠️ Gone · Yidhari Codex/, 'said first, since long labels are cut');
  type('just for you');
  assert.equal(routes().at(-1).pinned, B, 'the bridge answers "gone"');
  page.receive({ type: 'routed', ref: routes().at(-1).ref, result: 'none', reason: 'gone' });
  assert.equal(status.textContent, 'That sister has gone · it stayed here');
  assert.equal(input.value, 'just for you');
});

test('a picked sister who was the only one stays visible as gone, and her message never becomes a chat prompt', (t) => {
  const { page, picker, routes, type, frames } = open(t);
  page.receive({ type: 'sisters', chat: true, sisters: [SISTER_A] });
  picker.value = A;
  page.receive({ type: 'sisters', chat: true, sisters: [] });
  assert.equal(picker.hidden, false);
  type('just for you');
  assert.equal(routes().at(-1).pinned, A);
  assert.equal(frames().filter((frame) => frame.type === 'start').length, 0);
  picker.value = 'chat';
  picker.emit('change');
  assert.deepEqual([...picker.children].map((option) => option.value), ['chat', 'auto'], 'choosing again drops her');
  assert.equal(picker.hidden, true);
});

test('a gone sister who comes back is simply picked again', (t) => {
  const { page, picker } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A, SISTER_B] });
  picker.value = B;
  page.receive({ type: 'sisters', chat: false, sisters: [] });
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_B] });
  assert.equal(picker.value, B);
  assert.deepEqual([...picker.children].map((option) => option.textContent), ['🧭 Auto', SISTER_B.label]);
});

test('after "Which of me?", picking one of the matching sisters settles an @address', (t) => {
  const { page, picker, routes, type, input } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A, SISTER_B, KEYED] });
  type('@353 hi');
  assert.equal(routes().at(-1).address, '353');
  page.receive({ type: 'routed', ref: routes().at(-1).ref, result: 'choose', sisters: [SISTER_B, KEYED] });
  assert.equal(input.value, '@353 hi');
  picker.value = C;
  type(input.value);
  const { ref, ...frame } = routes().at(-1);
  assert.deepEqual(frame, { type: 'route', text: 'hi', via: 'typed', pinned: C });
});

test('pressing Send again without picking asks again; it never goes to whoever spoke last', (t) => {
  const { page, picker, routes, type, input } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A, SISTER_B, KEYED] });
  type('@353 hi');
  page.receive({ type: 'routed', ref: routes().at(-1).ref, result: 'choose', sisters: [SISTER_B, KEYED] });
  type(input.value);
  assert.equal(routes().at(-1).address, '353');
  picker.value = A; // not on ticket 353: the address still decides
  type('@353 hi');
  assert.deepEqual([routes().at(-1).address, routes().at(-1).pinned], ['353', undefined]);
});

test('a spoken address that reached nobody comes back with its address, not as a message for anyone', (t) => {
  const { page, routes, live, input } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
  live().onMessage({ text: 'Yidhari 57, status?', request: 'status?', address: '57' });
  page.receive({ type: 'routed', ref: routes().at(-1).ref, result: 'none', reason: 'no-match' });
  assert.equal(input.value, '@57 Yidhari 57, status?');
});

test('a message the bridge would drop is refused on the page and stays in the box', (t) => {
  const { page, routes, type, input, status, lines, live } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
  const before = lines().length;
  type('x'.repeat(4001));
  assert.match(status.textContent, /too long.*4000/i);
  assert.equal(input.value.length, 4001);
  type('\u200b\u200b');
  assert.match(status.textContent, /nothing to send/i);
  live().onMessage({ text: 'status?', request: 'status?', address: '0' });
  assert.match(status.textContent, /not a ticket/i);
  assert.equal(input.value, 'status?', 'spoken words are kept too');
  assert.equal(routes().length, 0);
  assert.equal(lines().length, before, 'no bubble for a message that was not sent');
  type('🌸'.repeat(4000)); // the bridge counts characters, not UTF-16 units
  assert.equal(routes().length, 1);
});

for (const [name, drop] of [
  ['a disconnect', (page) => { page.socket.onclose(); page.socket.onopen(); }],
  ['New chat', (page) => page.receive({ type: 'reset' })],
]) {
  test(`${name} forgets messages still waiting for a routed reply`, (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { page, routes, type, status, input } = open(t);
    page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
    type('hello');
    drop(page);
    const before = status.textContent;
    page.receive({ type: 'routed', ref: routes()[0].ref, result: 'none', reason: 'no-sisters' });
    assert.equal(status.textContent, before);
    assert.equal(input.value, '');
  });
}

for (const [name, drop] of [
  ['the last sister leaves', (page) => page.receive({ type: 'sisters', chat: false, sisters: [] })],
  ['the bridge disconnects', (page) => { page.socket.onclose(); page.socket.onopen(); }],
]) {
  test(`#372: approvals switch off when ${name}, and do not come back on by themselves`, (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { page, routes, type } = open(t);
    page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
    const box = page.nodes.get('#chat-approve');
    box.checked = true;
    box.emit('change');
    drop(page);
    assert.ok(!page.nodes.get('#chat-bar').classList.contains('approving'));
    page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
    assert.equal(box.checked, false);
    type('hi');
    assert.equal(routes().at(-1).approval, undefined);
  });
}

test('an address stays on the message unless it is ambiguous and no question is open: a pin alone would answer the ask', (t) => {
  const { page, picker, routes, type } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A, SISTER_B] });
  picker.value = B;
  type('@353 hi');
  assert.deepEqual([routes().at(-1).address, routes().at(-1).pinned], ['353', undefined], 'only one sister fits');
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A, SISTER_B, KEYED] });
  page.receive({ type: 'agent', kind: 'ask', source: 'Claude Code', id: 'abc123', text: 'Commit?' });
  type('@353 hi');
  assert.deepEqual([routes().at(-1).address, routes().at(-1).pinned], ['353', undefined], 'an ask is open');
});
