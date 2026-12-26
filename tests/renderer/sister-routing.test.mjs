// #353 R4b: the page's routing helpers: @57 addressing, frames, the sister list and statuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseTarget, parseRouted, parseSisters, routeFrame, routedStatus, typedAddress } from '../../renderer/sister-routing.js';

const A = 'a'.repeat(16);
const B = 'b'.repeat(16);
const SISTER_A = { session: A, label: 'Yidhari Claude Code · feat/352-x', ticket: '352', source: 'Claude Code', adapter: 'channel' };
const SISTER_B = { session: B, label: 'Yidhari Codex · alice/ops-57-x', ticket: 'OPS-57', source: 'Codex', adapter: 'paseo' };
const SISTER_G = { session: 'c'.repeat(16), label: 'Yidhari Gemini · feat/363-gemini-channel · 958812', ticket: '363', source: 'Gemini', adapter: 'gemini' };

test('@57 and @OPS-57 address a ticket and leave the rest of the message', () => {
  assert.deepEqual(typedAddress('@57 run the tests'), { address: '57', text: 'run the tests' });
  assert.deepEqual(typedAddress('@ops-57: ship it'), { address: 'OPS-57', text: 'ship it' });
  assert.deepEqual(typedAddress('@353, hi'), { address: '353', text: 'hi' });
  assert.deepEqual(typedAddress('@57'), { address: '57', text: '' });
});

test('anything else is not an address', () => {
  for (const text of ['hi @57 there', '@0 hi', '@1234567 hi', '@abc hi', '@57x hi', 'email@57 hi', '@ 57 hi', '']) {
    assert.equal(typedAddress(text), null, text);
  }
});

test('the route frame carries only what is set', () => {
  assert.deepEqual(JSON.parse(routeFrame({ ref: 'r1', text: 'hi', via: 'typed' })),
    { type: 'route', ref: 'r1', text: 'hi', via: 'typed' });
  assert.deepEqual(JSON.parse(routeFrame({ ref: 'r2', text: 'hi', via: 'voice', address: '57', pinned: A })),
    { type: 'route', ref: 'r2', text: 'hi', via: 'voice', address: '57', pinned: A });
});

test('the sister list is checked and labels are capped', () => {
  const list = parseSisters({ type: 'sisters', chat: true, sisters: [SISTER_A, { ...SISTER_B, label: 'x'.repeat(200) }, SISTER_G] });
  assert.equal(list.chat, true);
  assert.deepEqual(list.sisters[0], SISTER_A);
  assert.equal(list.sisters[1].label.length, 80);
  assert.deepEqual(list.sisters[2], SISTER_G);
  for (const bad of [{ chat: 'yes', sisters: [] }, { chat: true, sisters: 'no' },
    { chat: true, sisters: [{ ...SISTER_A, session: 'nope' }] },
    { chat: true, sisters: [{ ...SISTER_A, adapter: 'email' }] },
    { chat: true, sisters: [{ ...SISTER_A, label: 7 }] }]) {
    assert.throws(() => parseSisters({ type: 'sisters', ...bad }), undefined, JSON.stringify(bad));
  }
});

test('a muse sister is a known adapter (#363)', () => {
  const muse = { session: 'c'.repeat(16), label: 'Yidhari Muse · feat/363-x · d9d35c', ticket: '363', source: 'Muse', adapter: 'muse' };
  assert.deepEqual(parseSisters({ type: 'sisters', chat: false, sisters: [muse] }).sisters, [muse]);
});

test('a copilot sister is a known adapter (#363)', () => {
  const copilot = { session: 'd'.repeat(16), label: 'Yidhari Copilot · feat/363-x', ticket: '363', source: 'Copilot', adapter: 'copilot' };
  assert.deepEqual(parseSisters({ type: 'sisters', chat: false, sisters: [copilot] }).sisters, [copilot]);
});

test('a routed reply is checked', () => {
  assert.equal(parseRouted({ type: 'routed', ref: 'r1', result: 'sent', label: 'Yidhari X', session: A }).result, 'sent');
  assert.deepEqual(parseRouted({ type: 'routed', ref: 'r1', result: 'choose', sisters: [SISTER_A] }).sisters, [SISTER_A]);
  assert.equal(parseRouted({ type: 'routed', ref: 'r1', result: 'live', label: 'Yidhari Copilot' }).result, 'live');
  assert.throws(() => parseRouted({ type: 'routed', ref: 'r1', result: 'teleported' }));
  assert.throws(() => parseRouted({ type: 'routed', ref: 7, result: 'sent' }));
});

test('each result has a plain status', () => {
  const label = 'Yidhari Claude Code · feat/353-registry';
  assert.equal(routedStatus({ result: 'sent', label }), `Sent to ${label} · she'll answer when she sees it`);
  assert.equal(routedStatus({ result: 'queued', label }), `Queued for ${label} · after her current turn`);
  assert.equal(routedStatus({ result: 'answered' }), 'Answer sent');
  assert.equal(routedStatus({ result: 'choose', sisters: [SISTER_A, SISTER_B] }), `Which of me? ${SISTER_A.label}, ${SISTER_B.label} · pick one in To and press Send`);
  assert.equal(routedStatus({ result: 'choose', sisters: [] }), 'Which of me? Pick a sister in To and press Send');
  assert.equal(routedStatus({ result: 'none', reason: 'no-match' }, { address: '57' }), 'No sister on ticket 57 is listening · it stayed here');
  assert.equal(routedStatus({ result: 'none', reason: 'gone' }), 'That sister has gone · it stayed here');
  assert.equal(routedStatus({ result: 'gone', label }), 'That sister has gone · it stayed here');
  assert.equal(routedStatus({ result: 'none', reason: 'no-sisters' }), 'No sister is listening · it stayed here');
  assert.equal(routedStatus({ result: 'no-adapter', label }), `I can't reach ${label} · start her as a channel, through Paseo, in Muse, with a Copilot session ID or in Gemini`);
  assert.equal(routedStatus({ result: 'error', message: 'agent not found' }), "Couldn't send: agent not found");
  assert.equal(routedStatus({ result: 'live', label }), `${label} is live in a Copilot chat · talk to her there, or wait until it closes · it stayed here`);
});

test('who gets a message: an address, then the picker, then chat', () => {
  const sisters = [SISTER_A, SISTER_B];
  assert.deepEqual(chooseTarget({ address: '57', picked: 'chat', sisters, chat: true }), { route: true, pinned: null });
  assert.deepEqual(chooseTarget({ address: null, picked: A, sisters, chat: true }), { route: true, pinned: A });
  assert.deepEqual(chooseTarget({ address: null, picked: 'auto', sisters, chat: true }), { route: true, pinned: null });
  assert.deepEqual(chooseTarget({ address: null, picked: 'chat', sisters, chat: true }), { route: false });
  // Nobody listening: an unaddressed message is an ordinary chat message.
  assert.deepEqual(chooseTarget({ address: null, picked: 'auto', sisters: [], chat: false }), { route: false });
  // A picked sister who has gone is still asked for, so the bridge can say she has gone.
  assert.deepEqual(chooseTarget({ address: null, picked: B, sisters: [SISTER_A], chat: false }), { route: true, pinned: B });
});

test('#372: the route frame carries approval and an every-message note only when set', () => {
  assert.deepEqual(JSON.parse(routeFrame({ ref: 'r3', text: 'yes', via: 'voice', approval: true, note: 'every' })),
    { type: 'route', ref: 'r3', text: 'yes', via: 'voice', approval: true, note: 'every' });
  assert.deepEqual(JSON.parse(routeFrame({ ref: 'r4', text: 'hi', via: 'typed', approval: false, note: 'once' })),
    { type: 'route', ref: 'r4', text: 'hi', via: 'typed' });
});
