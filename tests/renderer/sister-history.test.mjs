// #387: the chat log files each entry by sister (her stable ID), so the page can
// show one conversation per sister. Old logs and chat files load unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatHistory, SISTER_FLOOR, parseChatFile } from '../../renderer/chat-history.js';
import { agentEvent, connectBridge } from '../../renderer/bridge-client.js';
import { parseRouted } from '../../renderer/sister-routing.js';
import { installPage } from './fake-dom.mjs';

const CATALOG = { attentive: {}, 'soft-smile': {}, neutral: {} };
const A = 'a'.repeat(16);
const ID_A = '1'.repeat(16);
const ID_B = '2'.repeat(16);
const LABEL_A = 'Yidhari Claude Code · feat/387-x · aaaaaa';
const SISTER_A = { session: A, label: LABEL_A, ticket: '387', source: 'Claude Code', adapter: 'channel', sister: ID_A };

function storage() {
  const items = new Map();
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => { items.set(key, String(value)); },
    removeItem: (key) => { items.delete(key); },
  };
}

function open(t) {
  const page = installPage(t);
  const history = new ChatHistory({ storage: storage(), legacy: null });
  connectBridge({
    catalog: CATALOG, onStart() {}, onFinish() {}, onExpression() {}, onText() {}, onSpeak() {},
    voiceAvailable: () => true, history,
    createLiveTalk: () => ({ state: 'off', start: async () => {}, stop() {}, setSpeaking() {} }),
  });
  page.socket.onopen();
  const routes = () => page.sent.map((frame) => JSON.parse(frame)).filter((frame) => frame.type === 'route');
  const type = (text) => { page.nodes.get('#chat-input').value = text; page.nodes.get('#chat-bar').emit('submit'); };
  const saved = () => history.load().entries;
  return { page, routes, type, saved, history };
}

test('agent events and routed replies keep a well-formed sister ID only', () => {
  const say = agentEvent({ kind: 'say', source: 'Claude Code', label: LABEL_A, sister: ID_A, text: 'Hi' }, CATALOG);
  assert.equal(say.sister, ID_A);
  const ask = agentEvent({ kind: 'ask', source: 'Claude Code', sister: ID_A, id: 'f'.repeat(16), text: 'Which?' }, CATALOG);
  assert.equal(ask.sister, ID_A);
  for (const bad of ['nope', 'A'.repeat(16), 7, '1'.repeat(17)]) {
    assert.equal(agentEvent({ kind: 'say', source: 'x', sister: bad, text: 'Hi' }, CATALOG).sister, undefined);
  }
  assert.equal(parseRouted({ ref: 'r1', result: 'sent', label: LABEL_A, sister: ID_A }).sister, ID_A);
  assert.equal(parseRouted({ ref: 'r1', result: 'sent', sister: '<script>' }).sister, undefined);
});

test("her say, report and ask are saved with her sister ID", (t) => {
  const { page, saved } = open(t);
  page.receive({ type: 'agent', kind: 'say', source: 'Claude Code', label: LABEL_A, sister: ID_A, text: 'Hi' });
  page.receive({ type: 'agent', kind: 'report', source: 'Claude Code', label: LABEL_A, sister: ID_A, status: 'done', text: 'Done' });
  page.receive({ type: 'agent', kind: 'ask', source: 'Claude Code', label: LABEL_A, sister: ID_A, id: 'f'.repeat(16), text: 'Which?' });
  page.receive({ type: 'agent', kind: 'say', source: 'Codex', text: 'Not listening' });
  assert.deepEqual(saved().map((entry) => [entry.kind, entry.source, entry.sister]), [
    ['say', LABEL_A, ID_A], ['report', LABEL_A, ID_A], ['ask', LABEL_A, ID_A], ['say', 'Codex', undefined],
  ]);
});

test('your message is filed with the sister once routed confirms she got it', (t) => {
  const { page, routes, type, saved } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
  type('please run the tests');
  assert.equal(saved().at(-1).sister, undefined, 'not before the bridge confirms');
  page.receive({ type: 'routed', ref: routes()[0].ref, result: 'sent', session: A, label: LABEL_A, sister: ID_A, adapter: 'channel' });
  assert.deepEqual(saved().at(-1), { who: 'you', text: 'please run the tests', sister: ID_A, sisterLabel: LABEL_A });
});

test('an undelivered message stays under All only', (t) => {
  const { page, routes, type, saved } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A] });
  for (const result of ['none', 'no-adapter', 'gone', 'live', 'error', 'choose']) {
    page.nodes.get('#chat-input').value = '';
    type(`try ${result}`);
    page.receive({ type: 'routed', ref: routes().at(-1).ref, result, session: A, label: LABEL_A, sister: ID_A,
      reason: 'gone', sisters: [SISTER_A], message: 'x' });
    assert.equal(saved().find((entry) => entry.text === `try ${result}`)?.sister, undefined, result);
  }
});

test('an answer to her question is filed with the sister who asked', (t) => {
  const { page, type, saved } = open(t);
  page.receive({ type: 'agent', kind: 'ask', source: 'Claude Code', label: LABEL_A, sister: ID_A, id: 'f'.repeat(16), text: 'Which?' });
  type('the first one');
  assert.deepEqual(saved().at(-1), { who: 'you', text: 'the first one', sister: ID_A, sisterLabel: LABEL_A });
});

test('old saved logs and chat files load unchanged, and the IDs survive a round trip', () => {
  const old = JSON.stringify({ version: 1, exportedAt: '2026-12-01T00:00:00.000Z', entries: [
    { who: 'you', text: 'hi' }, { who: 'agent', kind: 'say', source: 'Yidhari-57', text: 'hello' },
  ] });
  assert.deepEqual(parseChatFile(old).entries, [
    { who: 'you', text: 'hi' }, { who: 'agent', kind: 'say', source: 'Yidhari-57', text: 'hello' },
  ]);
  const history = new ChatHistory({ storage: storage(), legacy: null });
  history.add({ who: 'agent', kind: 'say', source: LABEL_A, text: 'hello', sister: ID_A });
  history.add({ who: 'you', text: 'hi', sister: ID_A, sisterLabel: LABEL_A });
  history.add({ who: 'you', text: 'bad', sister: 'nope', sisterLabel: LABEL_A });
  history.add({ who: 'yidhari', text: 'chat', sister: ID_A });
  const back = parseChatFile(history.exportFile()).entries;
  assert.deepEqual(back, [
    { who: 'agent', kind: 'say', source: LABEL_A, text: 'hello', sister: ID_A },
    { who: 'you', text: 'hi', sister: ID_A, sisterLabel: LABEL_A },
    { who: 'you', text: 'bad' },
    { who: 'yidhari', text: 'chat' },
  ]);
});

test('a chatty sister cannot push a quiet sister below her floor', () => {
  const history = new ChatHistory({ storage: storage(), legacy: null, maxEntries: SISTER_FLOOR + 20 });
  for (let i = 0; i < 5; i += 1) history.add({ who: 'agent', kind: 'say', source: 'quiet', text: `q${i}`, sister: ID_B });
  for (let i = 0; i < 200; i += 1) history.add({ who: 'agent', kind: 'say', source: 'chatty', text: `c${i}`, sister: ID_A });
  const kept = history.load().entries;
  assert.equal(kept.length, SISTER_FLOOR + 20);
  assert.deepEqual(kept.filter((entry) => entry.sister === ID_B).map((entry) => entry.text), ['q0', 'q1', 'q2', 'q3', 'q4']);
  assert.equal(kept.at(-1).text, 'c199', 'the newest are always kept');
});

test('above the floor, and when everyone is at it, the oldest still go first', () => {
  const history = new ChatHistory({ storage: storage(), legacy: null, maxEntries: 4, sisterFloor: 2 });
  for (const [text, sister] of [['a1', ID_A], ['b1', ID_B], ['a2', ID_A], ['b2', ID_B], ['a3', ID_A]]) {
    history.add({ who: 'agent', kind: 'say', source: 's', text, sister });
  }
  assert.deepEqual(history.load().entries.map((entry) => entry.text), ['b1', 'a2', 'b2', 'a3']);
  const tight = new ChatHistory({ storage: storage(), legacy: null, maxEntries: 2, sisterFloor: 2 });
  for (const [text, sister] of [['a1', ID_A], ['b1', ID_B], ['a2', ID_A]]) {
    tight.add({ who: 'agent', kind: 'say', source: 's', text, sister });
  }
  assert.deepEqual(tight.load().entries.map((entry) => entry.text), ['b1', 'a2'], 'the cap still wins');
});
