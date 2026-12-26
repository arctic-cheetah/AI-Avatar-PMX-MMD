// #352 F4: the 🎙️ Talk with Yidhari button, the wake greeting and the follow-up on the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectBridge, wakeFrame } from '../../renderer/bridge-client.js';
import { installPage } from './fake-dom.mjs';

const CATALOG = { attentive: {}, 'soft-smile': {}, neutral: {} };

/** A stand-in LiveTalk: records calls and exposes the page's callbacks. */
function fakeLiveTalk() {
  const fake = { deps: null, calls: [], state: 'off' };
  fake.create = (deps) => {
    fake.deps = deps;
    return {
      get state() { return fake.state; },
      start: async () => { fake.calls.push('start'); fake.state = 'waiting'; deps.onState('waiting'); },
      stop: () => { fake.calls.push('stop'); fake.state = 'off'; deps.onState('off'); },
      setSpeaking: (speaking) => fake.calls.push(`speaking:${speaking}`),
    };
  };
  return fake;
}

function open(t, options = {}) {
  const page = installPage(t);
  const live = fakeLiveTalk();
  const moods = [];
  const controls = connectBridge({
    catalog: CATALOG, onStart() {}, onFinish() {}, onExpression() {}, onText() {}, onSpeak() {},
    onGreeting: (reply) => moods.push(reply.mood),
    createLiveTalk: live.create, voiceAvailable: () => true, ...options,
  });
  if (options.bridge !== false) page.socket.onopen();
  const button = page.nodes.get('#chat-live');
  const frames = () => page.sent.map((frame) => JSON.parse(frame));
  return { page, live, controls, button, frames, moods };
}

test('the wake frame carries a fixed line, its mood, weight and gesture', () => {
  assert.deepEqual(JSON.parse(wakeFrame({ text: 'Yes?', mood: 'attentive', weight: 0.6, action: 'lean-in' })),
    { type: 'wake', text: 'Yes?', mood: 'attentive', weight: 0.6, action: 'lean-in' });
});

test('the button is off by default and says so in text', (t) => {
  const { button } = open(t);
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.match(button.textContent, /Talk with Yidhari/);
  assert.equal(button.disabled, false);
});

test('clicking the button starts live talk, shows it is live, and clicking again stops it', async (t) => {
  const { button, live } = open(t);
  button.emit('click');
  await Promise.resolve();
  assert.deepEqual(live.calls, ['start']);
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.match(button.textContent, /🔴/);
  assert.ok(button.classList.contains('live'));
  button.emit('click');
  assert.deepEqual(live.calls, ['start', 'stop']);
  assert.equal(button.getAttribute('aria-pressed'), 'false');
});

test('push-to-talk is disabled while live talk is on, so two recorders never share the mic', async (t) => {
  const { page, button } = open(t);
  const mic = page.nodes.get('#chat-mic');
  assert.equal(mic.disabled, false);
  button.emit('click');
  await Promise.resolve();
  assert.equal(mic.disabled, true);
});

test('"Hi Yidhari!" shows her fixed reply and asks the bridge to speak it with its gesture', (t) => {
  const { live, frames, page, moods } = open(t);
  live.deps.onWake({ address: null, request: '' });
  const wake = frames().filter((frame) => frame.type === 'wake');
  assert.equal(wake.length, 1);
  assert.ok(wake[0].text && wake[0].mood && wake[0].action);
  const lines = [...page.log().children];
  assert.equal(lines.at(-1).children[1].textContent, wake[0].text);
  assert.deepEqual(moods, [wake[0].mood]);
  assert.equal(frames().filter((frame) => frame.type === 'start').length, 0, 'no LLM call for the greeting');
});

test('a wake phrase that carries a request skips the greeting but nods, so you know she heard', (t) => {
  const actions = [];
  const { live, frames } = open(t, { onAction: (ref, from) => actions.push([ref, from]) });
  live.deps.onWake({ address: null, request: "what's the time?" });
  assert.equal(frames().filter((frame) => frame.type === 'wake').length, 0);
  assert.deepEqual(actions, [['nod-yes', 'chat']]);
});

test('your bubble shows your full words, wake phrase included', (t) => {
  const { live, frames, page } = open(t);
  live.deps.onMessage({ text: 'Hi Yidhari, say something cute and funny', request: 'say something cute and funny', address: null });
  const you = [...page.log().children].find((line) => line.className.includes('chat-you'));
  assert.equal(you.children[1].textContent, 'Hi Yidhari, say something cute and funny');
  assert.deepEqual(frames().filter((frame) => frame.type === 'start'),
    [{ type: 'start', prompt: 'Hi Yidhari, say something cute and funny' }]);
});

test('the follow-up goes down the chat path as your bubble', (t) => {
  const { live, frames, page } = open(t);
  live.deps.onMessage({ text: 'Run the tests, please.', address: null });
  assert.deepEqual(frames().filter((frame) => frame.type === 'start'), [{ type: 'start', prompt: 'Run the tests, please.' }]);
  const you = [...page.log().children].find((line) => line.className.includes('chat-you'));
  assert.equal(you.children[1].textContent, 'Run the tests, please.');
});

test("the follow-up answers an agent's open question", (t) => {
  const { live, frames, page } = open(t);
  page.receive({ type: 'agent', kind: 'ask', source: 'Claude Code', id: 'ab12', text: 'Commit?' });
  live.deps.onMessage({ text: 'Yes please', address: null });
  assert.deepEqual(frames().filter((frame) => frame.type === 'answer'), [{ type: 'answer', id: 'ab12', text: 'Yes please' }]);
});

test('a follow-up while she is busy waits in the chat box instead of being lost', (t) => {
  const { live, page } = open(t);
  page.receive({ type: 'start' }); // a reply is streaming
  live.deps.onMessage({ text: 'And another thing', address: null });
  assert.equal(page.nodes.get('#chat-input').value, 'And another thing');
});

test('an address is kept for the router and noted in the status line', (t) => {
  const { live, page } = open(t);
  live.deps.onMessage({ text: 'Status?', address: '57' });
  assert.match(page.nodes.get('#bridge-status').textContent, /57/);
});

test('her speech state mutes the live microphone', (t) => {
  const { controls, live } = open(t);
  controls.setSpeaking(true);
  controls.setSpeaking(false);
  assert.deepEqual(live.calls, ['speaking:true', 'speaking:false']);
});

test('a disconnect turns live talk off', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); // Keep the reconnect timer from firing after the test.
  const { page, button, live } = open(t);
  button.emit('click');
  await Promise.resolve();
  page.socket.onclose();
  assert.deepEqual(live.calls, ['start', 'stop']);
  assert.equal(button.getAttribute('aria-pressed'), 'false');
});

test('without the bridge the button stays disabled', (t) => {
  const { button } = open(t, { bridge: false });
  assert.equal(button.disabled, true);
});

// Review follow-ups on #359.
test('a wake that arrives while she is replying nods instead of showing a line the bridge would drop', (t) => {
  const actions = [];
  const { live, frames, page, moods } = open(t, { onAction: (ref, from) => actions.push([ref, from]) });
  page.receive({ type: 'start' });
  const before = page.log().children.length;
  live.deps.onWake({ address: null, request: '' });
  assert.equal(page.log().children.length, before, 'no greeting bubble');
  assert.deepEqual(moods, []);
  assert.equal(frames().filter((frame) => frame.type === 'wake').length, 0);
  assert.deepEqual(actions, [['nod-yes', 'chat']]);
});

test('live talk cannot start while push-to-talk has the microphone', async (t) => {
  let deny;
  const old = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => { if (old) Object.defineProperty(globalThis, 'navigator', old); else delete globalThis.navigator; });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: {
    getUserMedia: () => new Promise((_, reject) => { deny = () => reject(new Error('denied')); }),
  } } });
  const { page, button, live } = open(t);
  page.nodes.get('#chat-mic').emit('click'); // the permission prompt is open
  assert.equal(button.disabled, true);
  button.emit('click');
  assert.deepEqual(live.calls, []);
  deny();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(button.disabled, false, 'free again once push-to-talk is idle');
});
