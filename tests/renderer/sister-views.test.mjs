// #387: the chat log's view picker: All, then one view per sister by her stable ID.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatHistory, SISTER_FLOOR } from '../../renderer/chat-history.js';
import { MAX_LOG_LINES, connectBridge } from '../../renderer/bridge-client.js';
import { installPage } from './fake-dom.mjs';

const CATALOG = { attentive: {}, 'soft-smile': {}, neutral: {}, happy: {} };
const A = 'a'.repeat(16);
const B = 'b'.repeat(16);
const ID_A = '1'.repeat(16);
const ID_B = '2'.repeat(16);
const T1 = '3'.repeat(16);
const LABEL_A = 'Yidhari Claude Code · feat/387-x · aaaaaa';
const LABEL_B = 'Yidhari Claude Code · feat/387-x · bbbbbb';  // same branch, another sister
const SISTER_A = { session: A, label: LABEL_A, ticket: '387', source: 'Claude Code', adapter: 'channel', sister: ID_A };
const SISTER_B = { session: B, label: LABEL_B, ticket: '387', source: 'Claude Code', adapter: 'channel', sister: ID_B };

function storage() {
  const items = new Map();
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => { items.set(key, String(value)); },
    removeItem: (key) => { items.delete(key); },
  };
}

function open(t, { history = new ChatHistory({ storage: storage(), legacy: null }), ...extra } = {}) {
  const page = installPage(t);
  const spoken = [];
  connectBridge({
    catalog: CATALOG, onStart() {}, onFinish() {}, onExpression() {}, onText() {},
    onSpeak: (event) => spoken.push(event), voiceAvailable: () => true, history,
    createLiveTalk: () => ({ state: 'off', start: async () => {}, stop() {}, setSpeaking() {} }), ...extra,
  });
  page.socket.onopen();
  const view = page.nodes.get('#chat-view');
  const picker = page.nodes.get('#chat-to');
  const status = page.nodes.get('#bridge-status');
  const routes = () => page.sent.map((frame) => JSON.parse(frame)).filter((frame) => frame.type === 'route');
  const type = (text) => { page.nodes.get('#chat-input').value = text; page.nodes.get('#chat-bar').emit('submit'); };
  const pick = (value) => { view.value = value; view.emit('change'); };
  const options = () => [...view.children].map((option) => [option.value, option.textContent]);
  const shown = () => [...page.log().children].filter((line) => !line.hidden).map((line) => line.children[1].textContent);
  const say = (sister, label, text, extraFields = {}) => page.receive(
    { type: 'agent', kind: 'say', source: 'Claude Code', label, sister, text, ...extraFields });
  return { page, view, picker, status, routes, type, pick, options, shown, say, spoken, history };
}

test('the view picker is hidden until a sister has a conversation, then lists All and sisters by latest message', (t) => {
  const { view, options, say, page } = open(t);
  assert.equal(view.hidden, true);
  page.receive({ type: 'agent', kind: 'say', source: 'Codex', text: 'not listening' });
  assert.equal(view.hidden, true, 'a sister with no ID has no view');
  say(ID_A, LABEL_A, 'from A');
  say(ID_B, LABEL_B, 'from B');
  assert.equal(view.hidden, false);
  assert.deepEqual(options().map(([value]) => value), ['all', ID_B, ID_A], 'newest conversation first');
  assert.match(options()[0][1], /All/);
  say(ID_A, LABEL_A, 'A again');
  assert.deepEqual(options().map(([value]) => value), ['all', ID_A, ID_B]);
});

test("two sisters on one branch have separate views, each with only her messages and yours to her", (t) => {
  const { page, pick, shown, say, type, routes } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A, SISTER_B] });
  say(ID_A, LABEL_A, 'from A');
  say(ID_B, LABEL_B, 'from B');
  page.nodes.get('#chat-to').value = A;
  type('to A');
  page.receive({ type: 'routed', ref: routes().at(-1).ref, result: 'sent', session: A, label: LABEL_A, sister: ID_A, adapter: 'channel' });
  type('lost');
  page.receive({ type: 'routed', ref: routes().at(-1).ref, result: 'gone', session: A, label: LABEL_A, sister: ID_A });
  pick(ID_A);
  assert.deepEqual(shown(), ['from A', 'to A']);
  pick(ID_B);
  assert.deepEqual(shown(), ['from B']);
  pick('all');
  assert.deepEqual(shown(), ['from A', 'from B', 'to A', 'lost']);
});

test('a sister who changes branch keeps one view, named by her newest label', (t) => {
  const { options, say } = open(t);
  say(ID_A, LABEL_A, 'on 387');
  say(ID_A, 'Yidhari Claude Code · feat/388-y · aaaaaa', 'on 388');
  assert.deepEqual(options().slice(1), [[ID_A, 'Yidhari Claude Code · feat/388-y · aaaaaa']]);
});

test('hidden sisters count unread messages until their view is opened', (t) => {
  const { pick, options, say } = open(t);
  say(ID_A, LABEL_A, 'one');
  say(ID_B, LABEL_B, 'two');
  pick(ID_A);
  say(ID_B, LABEL_B, 'three');
  say(ID_B, LABEL_B, 'four');
  say(ID_A, LABEL_A, 'seen');
  assert.match(Object.fromEntries(options())[ID_B], /2 new/);
  assert.doesNotMatch(Object.fromEntries(options())[ID_A], /new/);
  pick(ID_B);
  assert.doesNotMatch(Object.fromEntries(options())[ID_B], /new/);
  pick('all');
  say(ID_B, LABEL_B, 'in All');
  assert.doesNotMatch(Object.fromEntries(options())[ID_B], /new/, 'All shows everything, so nothing is unread');
});

test("choosing her view sets To to her; All and a sister who isn't listening leave To alone", (t) => {
  const { page, picker, pick, status, say } = open(t);
  page.receive({ type: 'sisters', chat: false, sisters: [SISTER_A, SISTER_B] });
  say(ID_A, LABEL_A, 'a');
  say(ID_B, LABEL_B, 'b');
  say('9'.repeat(16), 'Yidhari Codex · gone', 'c');
  assert.equal(picker.value, 'auto');
  pick(ID_B);
  assert.equal(picker.value, B);
  assert.match(status.textContent, /To: Yidhari Claude Code · feat\/387-x · bbbbbb/);
  pick('all');
  assert.equal(picker.value, B, 'All does not change To');
  pick('9'.repeat(16));
  assert.equal(picker.value, B);
  assert.match(status.textContent, /isn't listening/);
});

test('hidden messages are still spoken, and replay works in every view', (t) => {
  const replays = [];
  const { page, pick, say, spoken } = open(t, { onReplayTurn: (turn) => replays.push(turn) });
  say(ID_A, LABEL_A, 'a');
  pick(ID_A);
  say(ID_B, LABEL_B, 'hidden but heard', { turn: T1 });
  page.receive({ type: 'turn', id: T1 });
  page.receive({ type: 'speak', id: 'c'.repeat(16), turn: T1, expression: 'happy', weight: 1, text: 'hidden but heard' });
  assert.equal(spoken.length, 1, 'speech does not depend on the view');
  const line = [...page.log().children].find((item) => item.children[1].textContent === 'hidden but heard');
  assert.equal(line.hidden, true);
  pick(ID_B);
  assert.equal(line.hidden, false);
  const button = line.querySelectorAll('button').find((item) => item.classList.contains('chat-replay'));
  button.emit('click');
  assert.deepEqual(replays, [T1]);
});

test('a refresh rebuilds the views from the saved log, with nothing unread', (t) => {
  const history = new ChatHistory({ storage: storage(), legacy: null });
  history.add({ who: 'agent', kind: 'say', source: LABEL_A, text: 'saved A', sister: ID_A });
  history.add({ who: 'you', text: 'old, unfiled' });
  history.add({ who: 'agent', kind: 'say', source: LABEL_B, text: 'saved B', sister: ID_B });
  const { options, pick, shown } = open(t, { history });
  assert.deepEqual(options().map(([value]) => value), ['all', ID_B, ID_A]);
  assert.ok(options().every(([, text]) => !/new/.test(text)));
  pick(ID_A);
  assert.deepEqual(shown(), ['saved A']);
});

test('New chat clears the views', (t) => {
  const { page, view, say } = open(t);
  say(ID_A, LABEL_A, 'a');
  page.receive({ type: 'reset' });
  assert.equal(view.hidden, true);
  assert.deepEqual([...view.children].map((option) => option.value), ['all']);
});

test("on screen, a chatty sister can't push a quiet sister's bubbles out either", (t) => {
  const { say, pick, shown } = open(t);
  for (let i = 0; i < 3; i += 1) say(ID_B, LABEL_B, `quiet ${i}`);
  for (let i = 0; i < MAX_LOG_LINES + 50; i += 1) say(ID_A, LABEL_A, `chatty ${i}`);
  pick(ID_B);
  assert.deepEqual(shown(), ['quiet 0', 'quiet 1', 'quiet 2']);
  pick(ID_A);
  assert.equal(shown().length, MAX_LOG_LINES - 3);
  assert.ok(SISTER_FLOOR < MAX_LOG_LINES);
});
