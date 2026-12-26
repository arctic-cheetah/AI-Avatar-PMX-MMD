/**
 * Sister routing on the page (#353 R4b): @57 addressing, the route frame, the
 * bridge's sister list and routed replies, and who gets a message.
 * The bridge resolves and delivers; see docs/talk-with-yidhari.md (R4).
 */

export const MAX_LABEL = 80;
const SESSION = /^[0-9a-f]{16,32}$/;
const REF = /^[A-Za-z0-9_-]{1,32}$/;
const TICKET = /^(?:[A-Za-z]{2,10}-)?[1-9]\d{0,5}$/;
const ADAPTERS = new Set(['channel', 'paseo', null]);
const RESULTS = new Set(['sent', 'queued', 'answered', 'choose', 'none', 'no-adapter', 'gone', 'error']);
/** "@57 …", "@OPS-57: …": a ticket at the very start, then a space, a comma, a colon or the end. */
const TYPED_ADDRESS = /^@((?:[A-Za-z]{2,10}-)?[1-9]\d{0,5})(?=$|[\s,:])[\s,:]*/u;

/** The ticket a typed message starts with, and the rest of it; null if none. */
export function typedAddress(text) {
  const match = TYPED_ADDRESS.exec(text);
  if (!match) return null;
  return { address: match[1].toUpperCase(), text: text.slice(match[0].length).trim() };
}

/**
 * One message for the bridge to route: only the fields that are set. approval
 * (#372) is the user's "Declare approval via voice and text"; note 'every' sends
 * the full note each time instead of once, then a tag.
 */
export function routeFrame({ ref, text, via, address = null, pinned = null, approval = false, note = 'once' }) {
  return JSON.stringify({
    type: 'route', ref, text, via,
    ...(address ? { address } : {}),
    ...(pinned ? { pinned } : {}),
    ...(approval === true ? { approval: true } : {}),
    ...(note === 'every' ? { note: 'every' } : {}),
  });
}

function sisterOf(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.session !== 'string' || !SESSION.test(entry.session) ||
    typeof entry.label !== 'string' || typeof entry.source !== 'string' || !ADAPTERS.has(entry.adapter ?? null) ||
    (entry.ticket !== null && entry.ticket !== undefined && (typeof entry.ticket !== 'string' || !TICKET.test(entry.ticket)))) {
    throw new Error('Invalid sister');
  }
  return { session: entry.session, label: entry.label.slice(0, MAX_LABEL), ticket: entry.ticket ?? null,
    source: entry.source.slice(0, MAX_LABEL), adapter: entry.adapter ?? null };
}

/** The bridge's sister list: who is listening, and whether its chat LLM is there too. */
export function parseSisters(event) {
  if (typeof event.chat !== 'boolean' || !Array.isArray(event.sisters)) throw new Error('Invalid sisters');
  return { chat: event.chat, sisters: event.sisters.map(sisterOf) };
}

/** The bridge's answer to one route frame. */
export function parseRouted(event) {
  if (typeof event.ref !== 'string' || !REF.test(event.ref) || !RESULTS.has(event.result)) throw new Error('Invalid routed');
  return {
    ref: event.ref, result: event.result,
    ...(typeof event.label === 'string' ? { label: event.label.slice(0, MAX_LABEL) } : {}),
    ...(typeof event.reason === 'string' ? { reason: event.reason } : {}),
    ...(typeof event.message === 'string' ? { message: event.message.slice(0, 200) } : {}),
    ...(event.result === 'choose' ? { sisters: (Array.isArray(event.sisters) ? event.sisters : []).map((entry) =>
      sisterOf({ source: '', adapter: null, ...entry })) } : {}),
  };
}

/** The status line for a routed reply. */
export function routedStatus(reply, { address = null } = {}) {
  const who = reply.label || 'that sister';
  switch (reply.result) {
    case 'sent': return `Sent to ${who} · she'll answer when she sees it`;
    case 'queued': return `Queued for ${who} · after her current turn`;
    case 'answered': return 'Answer sent';
    case 'choose': return 'Which of me? Pick a sister in To and press Send';
    case 'no-adapter': return `I can't reach ${who} · start her as a channel or through Paseo`;
    case 'gone': return 'That sister has gone · it stayed here';
    case 'error': return `Couldn't send: ${reply.message || 'unknown error'}`;
    default:
      if (reply.reason === 'no-match') return `No sister on ticket ${address ?? '?'} is listening · it stayed here`;
      if (reply.reason === 'gone') return 'That sister has gone · it stayed here';
      return 'No sister is listening · it stayed here';
  }
}

/** True when a routed message reached nobody, so its words go back in the box. */
export function undelivered(reply) {
  return !['sent', 'queued', 'answered'].includes(reply.result);
}

/**
 * Who gets a message. An address always routes; then the To picker decides:
 * a sister (pinned), Auto (routed if anyone listens) or Chat.
 */
export function chooseTarget({ address, picked, sisters }) {
  if (address) return { route: true, pinned: null };
  if (picked === 'chat') return { route: false };
  if (picked && picked !== 'auto') return { route: true, pinned: picked };
  return sisters.length ? { route: true, pinned: null } : { route: false };
}
