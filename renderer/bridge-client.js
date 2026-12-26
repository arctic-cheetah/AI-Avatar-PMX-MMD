/** Bridge client: chat input, voice input, text preview, moods, and (with bridge --speech) spoken clip IDs. */
import { VoiceInput, requestTranscript, voiceSupported } from './voice-input.js';
import { LiveTalk, browserLiveMicrophone, liveTalkSupported, wakeReply } from './live-talk.js';
import { renderMarkdown, plainText } from './markdown.js';
import { ChatHistory, SISTER_FLOOR, SISTER_ID } from './chat-history.js';
import { ALL, SisterViews } from './sister-views.js';
import { confidenceOf, unsureMark } from './certainty-tell.js';
import { ACTION_CATALOG, actionWordOf, parseActionRef } from './speech-actions.js';
import { BUFFERING_MODES, connectFrame, settingsFrame } from './speech-buffering.js';
import { voiceConnectFrame, voiceFrame } from './voice-options.js';
import { UTTERANCE_ID } from './utterance-tracker.js';
import { sensesFrame, stateFrame } from './avatar-state.js';
import { MAX_LABEL, chooseTarget, parseRouted, parseSisters, routeFrame, routeProblem, routedStatus, typedAddress, undelivered } from './sister-routing.js';

const CLIP_ID = /^[0-9a-f]{16}$/;
const TURN_ID = /^[0-9a-f]{16}$/;
const MAX_RESET_TURNS = 1000;
const REPLAY_LABEL = '▶ Replay';
const MAX_PROMPT = 2000;
const MAX_REPLY = 50000;
/** Chat-log bubbles kept in the DOM (#24); the oldest are evicted first. */
export const MAX_LOG_LINES = 200;
const MAX_SOURCE = 40;
const REPORT_STATUS = new Set(['progress', 'done', 'error']);
const ASK_ID = /^[0-9a-f]{1,32}$/;
const PLAYBACK_STATES = new Set(['playing', 'finished', 'cancelled', 'failed']);
const MAX_CLIPS = 1000;
const SUMMARY_LENGTH = 80;
const RESTORED_NOTE = "Restored from earlier · Yidhari won't remember these in new replies";
const DAMAGED_NOTE = 'Part of the earlier chat could not be restored';

/** The one message that starts a reply, whether the prompt was typed or spoken. */
export function startFrame(prompt) {
  return JSON.stringify(prompt === null ? { type: 'start' } : { type: 'start', prompt });
}

/** The user's reply to a coding agent's ask (#27); it does not start a chat reply. */
export function answerFrame(id, text) {
  return JSON.stringify({ type: 'answer', id, text });
}

/**
 * New chat: the bridge stops any reply, forgets the conversation and answers with a reset event.
 * turns names the cleared bubbles' spoken turns, whose audio the bridge then deletes (#152).
 */
export function resetFrame(turns = []) {
  const valid = [...new Set(turns.filter((turn) => typeof turn === 'string' && TURN_ID.test(turn)))].slice(-MAX_RESET_TURNS);
  return JSON.stringify(valid.length ? { type: 'reset', turns: valid } : { type: 'reset' });
}

/** The line's certainty level (#327), if the event names a valid one. */
function confidenceField(event) {
  const confidence = confidenceOf(event.confidence);
  return confidence ? { confidence } : {};
}

/** The bubble's spoken turn (#152), if the event names a valid one. */
function turnOf(event) {
  return typeof event.turn === 'string' && TURN_ID.test(event.turn) ? { turn: event.turn } : {};
}

/**
 * False when the page URL has ?bridge=off (#215): a test page that must not
 * take agent speech from the live avatar, since the bridge routes it to the
 * most recently connected page.
 */
export function bridgeEnabled(search = globalThis.location?.search ?? '') {
  return new URLSearchParams(search).get('bridge') !== 'off';
}

/** Speech playback status (#57): what this page did with an agent utterance's clips. */
export function playbackFrame(id, state, counts = null) {
  if (typeof id !== 'string' || !UTTERANCE_ID.test(id) || !PLAYBACK_STATES.has(state)) throw new Error('Invalid playback');
  // Played and skipped clip counts on a final frame (#340 review); invalid counts are left out.
  const count = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_CLIPS;
  const extra = counts && count(counts.played) && count(counts.skipped) ? { played: counts.played, skipped: counts.skipped } : {};
  return JSON.stringify({ type: 'playback', id, state, ...extra });
}

/** Page-open greeting (#129): the bridge speaks this fixed phrase without the LLM. */
export function greetFrame({ text, mood, weight }) {
  return JSON.stringify({ type: 'greet', text, mood, weight });
}

/** Reply to "Hi Yidhari!" (#352): a fixed phrase and gesture, spoken without the LLM. */
export function wakeFrame({ text, mood, weight, action }) {
  return JSON.stringify({ type: 'wake', text, mood, weight, action });
}

/** #387: a validated event's sister ID, for filing its entry; none when it has none. */
const sisterIdOf = (event) => (event.sister ? { sister: event.sister } : {});

/**
 * Validate a coding agent's event (#27): a say line or a full report for the chat log, or a rest mood.
 * @returns {{ kind: 'say', source: string, text: string } |
 *   { kind: 'report', source: string, status: string, text: string } |
 *   { kind: 'mood', source: string, name: string, weight: number } |
 *   { kind: 'action', source: string, name: string }}
 */
export function agentEvent(event, catalog) {
  if (typeof event.source !== 'string') throw new Error('Invalid agent source');
  // #353: a listening sister's bubble shows her label, such as "Yidhari Claude Code · feat/353-x".
  const source = typeof event.label === 'string' && event.label.trim()
    ? event.label.slice(0, MAX_LABEL) : event.source.slice(0, MAX_SOURCE);
  // #387: her stable ID files the bubble in her conversation; a bad one is left out.
  const sister = typeof event.sister === 'string' && SISTER_ID.test(event.sister) ? { sister: event.sister } : {};
  if (event.kind === 'say') {
    if (typeof event.text !== 'string') throw new Error('Invalid agent text');
    return { kind: 'say', source, ...sister, text: event.text.slice(0, MAX_REPLY), ...turnOf(event), ...confidenceField(event) };
  }
  if (event.kind === 'ask' || event.kind === 'ask-closed') {
    if (typeof event.id !== 'string' || !ASK_ID.test(event.id)) throw new Error('Invalid ask id');
    if (event.kind === 'ask-closed') return { kind: 'ask-closed', source, ...sister, id: event.id };
    if (typeof event.text !== 'string') throw new Error('Invalid ask');
    return { kind: 'ask', source, ...sister, id: event.id, text: event.text.slice(0, MAX_REPLY), ...turnOf(event) };
  }
  if (event.kind === 'report') {
    if (typeof event.text !== 'string' || !REPORT_STATUS.has(event.status)) throw new Error('Invalid agent report');
    return { kind: 'report', source, ...sister, status: event.status, text: event.text.slice(0, MAX_REPLY), ...turnOf(event),
      ...confidenceField(event) };
  }
  if (event.kind === 'mood') {
    if (!Object.hasOwn(catalog, event.name) || typeof event.weight !== 'number' || !Number.isFinite(event.weight)) {
      throw new Error('Invalid agent mood');
    }
    return { kind: 'mood', source, name: event.name, weight: Math.max(0, Math.min(1, event.weight)) };
  }
  if (event.kind === 'action') {
    // play_action (#269): a catalog action or pose:<name>, never a path.
    const action = parseActionRef(event.name);
    if (!action) throw new Error('Invalid agent action');
    return { kind: 'action', source, name: action.ref };
  }
  throw new Error('Unknown agent event');
}

/**
 * Connect the chat UI to the bridge. history keeps the visible log across a page
 * refresh (#105); win is the window whose pagehide saves a reply still streaming.
 * onActivity fires on every sent chat message, bridge event and voice-input
 * state change, and onAskChange(open) when an agent ask opens or closes; both
 * feed the idle timer (#71). With bridge false (#215) no WebSocket is opened
 * and the chat stays disabled; the restored log is still shown.
 */
export function connectBridge({ catalog, onStart, onFinish, onExpression, onText, onSpeak, onFiller, onReset, onAgentSay, onAgentMood, onAction, onTurn, greeting = null, onGreeting,
  onActivity, onAskChange, onReplayTurn, onSettings, onConnected, onUtterance, onDisconnect, speechBuffering = () => null, questionPitchFill = () => null, onVoice, history = new ChatHistory(), win = globalThis, bridge = true,
  createLiveTalk = (deps) => new LiveTalk(deps), voiceAvailable = null }) {
  const button = document.querySelector('#bridge-start');
  const status = document.querySelector('#bridge-status');
  const chatBar = document.querySelector('#chat-bar');
  const chatInput = document.querySelector('#chat-input');
  const chatInputResizer = document.querySelector('#chat-input-resizer');
  const chatSend = document.querySelector('#chat-send');
  const chatMic = document.querySelector('#chat-mic');
  const chatLive = document.querySelector('#chat-live');
  const chatTo = document.querySelector('#chat-to');
  const chatView = document.querySelector('#chat-view');  // #387: All or one sister's conversation
  const views = new SisterViews();
  const VIEW_TITLE = chatView?.title ?? '';
  // #372: "Declare approval via voice and text", for this page session only.
  const approvalRow = document.querySelector('#chat-approval');
  const approveBox = document.querySelector('#chat-approve');
  const noteSelect = document.querySelector('#chat-note');
  /** #353: who is listening, whether the bridge has its chat LLM, and messages awaiting a routed reply. */
  let sisters = [];
  let chatAvailable = true;
  const routing = new Map();
  /** The sister picked in To, kept so she can be shown as gone. */
  let pickedSister = null;
  let routeCount = 0;
  updatePicker();  // hidden until a sister listens
  // Injected by tests; the browser checks for a recorder (🎤 Talk) or an AudioWorklet (live talk).
  const micSupported = () => (voiceAvailable ? voiceAvailable() : voiceSupported());
  const liveSupported = () => (voiceAvailable ? voiceAvailable() : liveTalkSupported());
  /** @type {LiveTalk | null} set below; the 🎤 button's first update runs before it exists. */
  let liveTalk = null;
  let wakes = 0;
  const chatLog = document.querySelector('#chat-log');
  const chatNew = document.querySelector('#chat-new');
  const chatSave = document.querySelector('#chat-save');
  const chatImport = document.querySelector('#chat-import');
  const chatImportFile = document.querySelector('#chat-import-file');
  let socket;
  let busy = false;
  let reply = null;
  /** The streamed reply's Markdown source; the bubble is rendered from it, never read back. */
  let replySource = '';
  /** A coding agent's open question; while set, the chat bar answers it. */
  let pendingAsk = null;
  /**
   * Spoken turns (#152): turn ID → its bubble, its saved entry's id and its replay button.
   * final is set once the turn is known to have no audio left.
   * @type {Map<string, { line: HTMLElement, entryId: string | null, saved: boolean, button: HTMLButtonElement | null, final: boolean }>}
   */
  const turns = new Map();
  let replayEnabled = true;
  /** The streaming reply's turn, and the greeting bubble awaiting its turn. */
  let replyTurn = null;
  let greetingLine = null;
  const chatPlaceholder = chatInput.placeholder;

  function setPendingAsk(ask) {
    const wasOpen = Boolean(pendingAsk);
    pendingAsk = ask;
    if (wasOpen !== Boolean(ask)) onAskChange?.(Boolean(ask));
    chatInput.placeholder = ask ? `Answer ${ask.source}…` : chatPlaceholder;
    chatBar.classList.toggle('answering', Boolean(ask));
  }

  /**
   * Append a chat bubble (user, Yidhari, or Yidhari speaking for an agent); returns the message element.
   * Yidhari's and agents' bubbles hold Markdown (#89); the user's and status lines stay plain text.
   */
  function addLine(who, source = null) {
    const line = document.createElement('div');
    line.className = `chat-line chat-${who}`;
    const label = document.createElement('span');
    label.className = 'chat-who';
    label.textContent = who === 'you' ? 'You' : who === 'tool' ? 'Status'
      : who === 'agent' ? (source.startsWith('Yidhari ') ? source : `Yidhari · for ${source}`) : 'Yidhari';
    const body = document.createElement('div');
    body.className = who === 'you' || who === 'tool' ? 'chat-text' : 'chat-text chat-md';
    line.append(label, body);
    line.hidden = !views.shows(undefined);  // #387: unfiled lines show under All only
    chatLog.append(line);
    trimLog();
    chatLog.scrollTop = chatLog.scrollHeight;
    return body;
  }

  /**
   * Bound the chat log (#24): evict the oldest bubbles beyond MAX_LOG_LINES.
   * The in-flight reply and the greeting awaiting its turn are never evicted,
   * and an evicted bubble's spoken-turn record goes with it.
   */
  function trimLog() {
    const keep = new Set();
    if (reply) keep.add(reply.parentElement);
    if (greetingLine) keep.add(greetingLine);
    while (chatLog.children.length > MAX_LOG_LINES) {
      // `children` is a live HTMLCollection in a real browser: no .find().
      const lines = [...chatLog.children];
      // #387: as in the saved log, take from conversations above the floor first.
      const sizes = new Map();
      for (const line of lines) sizes.set(line.dataset.sister, (sizes.get(line.dataset.sister) ?? 0) + 1);
      const oldest = lines.find((line) => !keep.has(line) && sizes.get(line.dataset.sister) > SISTER_FLOOR)
        ?? lines.find((line) => !keep.has(line));
      if (!oldest) break;
      for (const [turn, record] of turns) {
        if (record.line === oldest) turns.delete(turn);
      }
      chatLog.removeChild(oldest);
    }
  }

  /** Remember which bubble a spoken turn belongs to. */
  function bindTurn(turn, line, entryId = null, saved = false) {
    if (!turns.has(turn)) turns.set(turn, { line, entryId, saved, button: null, final: false });
  }

  /** Give a bubble its replay button, once. */
  function addReplayButton(turn) {
    const record = turns.get(turn);
    if (!record || record.button) return;
    const button = document.createElement('button');
    button.setAttribute('type', 'button');
    button.className = 'chat-replay';
    button.textContent = REPLAY_LABEL;
    button.setAttribute('aria-label', 'Replay this message');
    button.disabled = !replayEnabled;
    button.addEventListener('click', () => {
      if (!button.disabled) onReplayTurn?.(turn);
    });
    record.button = button;
    record.line.append(button);
  }

  /** A clip of this turn arrived: show the button and save the turn with its entry. */
  function turnSpoke(turn) {
    const record = turns.get(turn);
    if (!record) return;
    addReplayButton(turn);
    if (record.entryId && !record.saved) {
      // By id: another tab may have saved entries since this one was added (#154).
      record.saved = history.setTurn(record.entryId, turn);
    }
  }

  /** The turn has no audio to replay; its button says so and stays disabled. */
  function finalTurn(turn, label) {
    const record = turns.get(turn);
    if (!record?.button) return;
    record.final = true;
    record.button.disabled = true;
    record.button.textContent = label;
    record.button.setAttribute('aria-label', label);
    record.button.classList.add('chat-replay-gone');
  }

  /** Every turn the chat log can still replay, saved or live, oldest first. */
  function chatTurns() {
    return [...history.entries.map((entry) => entry.turn).filter(Boolean), ...turns.keys()];
  }

  /** A report bubble: status and plain first line as the summary, the full Markdown when opened. */
  function addReport({ source, status, text, confidence }) {
    const body = addLine('agent', source);
    body.parentElement.classList.add(`chat-report-${status}`);
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const first = plainText(text.trimStart().split('\n', 1)[0]);
    summary.textContent = `Report · ${status}: ${first.length > SUMMARY_LENGTH ? `${first.slice(0, SUMMARY_LENGTH)}…` : first}`;
    const full = document.createElement('div');
    full.className = 'chat-report-body chat-md';
    renderMarkdown(full, text);
    details.append(summary, full);
    body.append(details);
    return body;
  }

  /** #327: mark a low-confidence bubble on its label, so its Markdown is left as written (#338 review). */
  function markUnsure(line, confidence) {
    if (confidence !== 'low') return;
    line.classList.add('chat-unsure');
    line.children[0].textContent += unsureMark(confidence);
  }

  /** Label a reply that stopped before it finished. */
  function markInterrupted(body) {
    body.parentElement.classList.add('chat-interrupted');
    body.parentElement.children[0].textContent += ' · interrupted';
  }

  /** Draw one saved or live log entry and return its line; a restored ask is shown as no longer waiting. */
  /** #387: file a bubble under its sister and show or hide it for the open view. */
  function fileLine(line, sister) {
    if (sister) line.dataset.sister = sister;
    line.hidden = !views.shows(line.dataset.sister);
  }

  function renderEntry(entry, options) {
    const line = drawEntry(entry, options);
    fileLine(line, entry.sister);
    return line;
  }

  function drawEntry(entry, { restored = false } = {}) {
    let body;
    if (entry.who === 'you' || entry.who === 'tool') {
      body = addLine(entry.who);
      body.textContent = entry.text;
    } else if (entry.who === 'yidhari') {
      body = addLine('yidhari');
      renderMarkdown(body, entry.text);
    } else if (entry.kind === 'report') {
      const line = addReport(entry).parentElement;
      markUnsure(line, entry.confidence);
      return line;
    } else {
      body = addLine('agent', entry.source);
      renderMarkdown(body, entry.kind === 'ask' ? `❓ ${entry.text}` : entry.text);
      if (entry.kind === 'ask' && restored) body.parentElement.classList.add('chat-ask-closed');
    }
    markUnsure(body.parentElement, entry.confidence);
    if (entry.interrupted) markInterrupted(body);
    return body.parentElement;
  }

  /**
   * Show a live entry and save it for a refresh. A spoken turn is bound to the
   * bubble now, and saved with the entry once its first clip arrives (#152).
   */
  function show(entry, turn = null) {
    views.note(entry, { live: true });
    const line = renderEntry(entry);
    const saved = history.add(entry) ? history.last() : null;
    if (turn) bindTurn(turn, line, saved?.id ?? null);
    if (entry.sister) updateViews();
    return { id: saved?.id ?? null, line };
  }

  /** #387: rebuild the view picker: hidden until some sister has a conversation here. */
  function updateViews() {
    if (typeof chatView?.replaceChildren !== 'function') return;
    const options = views.options();
    chatView.replaceChildren(...options.map(([value, text]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      return option;
    }));
    chatView.value = views.view;
    chatView.hidden = options.length < 2;
    // A narrow picker cuts the label's end, which is the ID telling same-branch sisters apart.
    chatView.title = views.view === ALL ? VIEW_TITLE : `Showing ${views.label(views.view)}`;
  }

  /** #387: show the chosen conversation; her view also points To at her, if she is listening. */
  function chooseView(value) {
    if (!views.choose(value)) {
      value = ALL;  // a view that no longer exists
      views.choose(ALL);
    }
    for (const line of chatLog.children) line.hidden = !views.shows(line.dataset.sister);
    updateViews();
    chatLog.scrollTop = chatLog.scrollHeight;
    if (value === ALL) { status.textContent = 'Showing all messages'; return; }
    const label = views.label(value);
    const listening = sisters.find((sister) => sister.sister === value);
    if (listening && chatTo && !chatTo.hidden) {
      chatTo.value = listening.session;
      updatePicker();
      status.textContent = `Showing ${label} · To: ${listening.label}`;
    } else {
      status.textContent = `Showing ${label} · she isn't listening, so To is unchanged`;
    }
  }

  chatView?.addEventListener?.('change', () => chooseView(chatView.value));

  /** #387: file restored or imported entries into views, with nothing unread. */
  function restoreViews(entries) {
    views.clear();
    for (const entry of entries) views.note(entry);
    updateViews();
  }

  /** Show an imported log (#192): display only, exactly like a refresh restore. */
  function showImported({ damaged }) {
    turns.clear();
    greetingLine = null;
    chatLog.replaceChildren();
    restoreViews(history.entries);
    history.entries.forEach((entry) => {
      const { id, ...shown } = entry;
      const line = renderEntry(shown, { restored: true });
      if (shown.turn) {
        bindTurn(shown.turn, line, id ?? null, true);
        addReplayButton(shown.turn);
      }
    });
    if (damaged) addNote(DAMAGED_NOTE);
    addNote(RESTORED_NOTE);
    status.textContent = 'Chat imported · display only';
  }

  /** A status line about restoring; shown only, never saved. */
  function addNote(text) {
    const body = addLine('tool');
    body.textContent = text;
    body.parentElement.classList.add('chat-restored');
  }

  /** Save the streamed reply once: complete on end, interrupted otherwise. */
  function finishReply({ interrupted = false } = {}) {
    if (reply && replySource) {
      const spoken = replyTurn && turns.get(replyTurn)?.button;
      if (interrupted) markInterrupted(reply);
      history.add({ who: 'yidhari', text: replySource, ...(interrupted ? { interrupted: true } : {}), ...(spoken ? { turn: replyTurn } : {}) });
      // A clip that arrives after the end still saves the turn with this entry.
      const record = replyTurn && turns.get(replyTurn);
      if (record) Object.assign(record, { entryId: history.last()?.id ?? null, saved: Boolean(spoken) });
    }
    reply = null; replySource = ''; replyTurn = null;
  }

  function canSend() {
    return !busy && socket?.readyState === WebSocket.OPEN;
  }

  function setChatEnabled(enabled) {
    chatInput.disabled = !enabled;
    chatSend.disabled = !enabled;
    updateMic();
    chatNew.disabled = socket?.readyState !== WebSocket.OPEN;
  }

  /** True after the user drags the composer; typing must not undo that size. */
  let chatInputSized = false;

  /** Grow with the text until the user resizes it. Pass reset after a send. */
  function fitChatInput({ reset = false } = {}) {
    if (reset) chatInputSized = false;
    if (chatInputSized) {
      chatInput.style.overflowY = chatInput.scrollHeight > chatInput.clientHeight + 1 ? 'auto' : 'hidden';
      return;
    }
    chatInput.style.height = 'auto';
    const next = chatInput.scrollHeight;
    const cap = Number.parseFloat(getComputedStyle(chatInput).maxHeight);
    const capped = Number.isFinite(cap) && next > cap;
    chatInput.style.height = `${capped ? cap : next}px`;
    chatInput.style.overflowY = capped ? 'auto' : 'hidden';
  }

  /**
   * #353: the To picker, rebuilt from the bridge's sister list. A picked sister
   * stays picked, even once she has gone: her messages then come back with
   * "gone" instead of quietly going to someone else.
   */
  function updatePicker(next = sisters) {
    const listed = [...next, ...sisters];
    sisters = next;
    if (approvalRow) approvalRow.hidden = sisters.length === 0;
    if (sisters.length === 0) setApproval(false);  // never left on without its switch (#372)
    if (typeof chatTo?.replaceChildren !== 'function') return;  // a page without the picker still routes @57
    const previous = chatTo.value;
    pickedSister = listed.find((sister) => sister.session === previous)
      ?? (pickedSister?.session === previous ? pickedSister : null);
    const gone = pickedSister && !sisters.includes(pickedSister) ? pickedSister : null;
    const options = [
      ...(chatAvailable ? [['chat', '💬 Chat']] : []),
      ['auto', '🧭 Auto'],
      ...sisters.map((sister) => [sister.session, sister.label]),
      ...(gone ? [[gone.session, `⚠️ Gone · ${gone.label}`]] : []),
    ];
    chatTo.replaceChildren(...options.map(([value, text]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      return option;
    }));
    chatTo.hidden = sisters.length === 0 && !gone;
    chatTo.value = options.some(([value]) => value === previous) ? previous : (chatAvailable ? 'chat' : 'auto');
  }

  chatTo?.addEventListener?.('change', () => updatePicker());  // picking someone else drops a gone sister

  /** #372: true while the user has declared approval via voice and text. */
  function approving() {
    return approveBox?.checked === true;
  }

  /** #372: show the approval state on the chat bar and in the status line. */
  function setApproval(on) {
    if (approveBox) approveBox.checked = on;
    chatBar.classList.toggle('approving', on);
  }

  // Off on every page load, even if the browser restores form state on reload (#372).
  setApproval(false);

  approveBox?.addEventListener?.('change', () => {
    setApproval(approving());
    status.textContent = approving()
      ? '✅ Approvals on · typed messages may approve; a spoken yes needs a read-back first'
      : 'Approvals off · messages are chat only';
  });

  /**
   * The words to put back in the box if nobody gets them. A spoken address is
   * written as @57, so sending again cannot reach someone else.
   */
  function returnedText(shown, via, address) {
    return via === 'voice' && address ? `@${address} ${shown}` : shown;
  }

  /** #353: send a message to a sister through the bridge's router; your bubble shows first. */
  function routePrompt(shown, text, via, address, pinned) {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    const problem = routeProblem(text, address);
    if (problem) {
      // The bridge drops such a frame without a reply, so say it here and keep the words.
      chatInput.value = shown;
      fitChatInput();
      status.textContent = `${problem} · it stayed here`;
      return true;
    }
    onActivity?.();
    const { id: entryId, line } = show({ who: 'you', text: shown });
    chatInput.value = '';
    fitChatInput({ reset: true });
    const ref = `r${++routeCount}`;
    routing.set(ref, { text: returnedText(shown, via, address), address, entryId, line });
    // A sister picked to settle "Which of me?" replaces the address, which the bridge would let win.
    socket.send(routeFrame({ ref, text, via, address: pinned ? null : address, pinned, approval: approving(),
      note: noteSelect?.value === 'every' ? 'every' : 'once' }));
    status.textContent = address ? `Sending to ticket ${address}…` : 'Sending to a sister…';
    return true;
  }

  /**
   * Show a prompt as the user's bubble, then answer an open ask, route it to a
   * sister (#353) or start a chat reply; false if the bridge cannot take it now.
   */
  function sendPrompt(prompt, { via = 'typed', address = null } = {}) {
    if (!prompt) return false;
    let text = prompt;
    if (!address && via === 'typed') {
      const typed = typedAddress(prompt);
      if (typed) ({ address, text } = typed);
    }
    if (!(pendingAsk && !address)) {
      const picked = !chatTo || chatTo.hidden ? null : chatTo.value;
      const target = chooseTarget({ address, picked, sisters, asking: Boolean(pendingAsk) });
      if (target.route) return routePrompt(prompt, text, via, address, target.pinned);
    }
    if (!canSend()) return false;
    onActivity?.();
    // #387: an answer belongs to the conversation of the sister who asked.
    const asker = pendingAsk?.sister ? { sister: pendingAsk.sister, sisterLabel: pendingAsk.source } : {};
    show({ who: 'you', text: prompt, ...asker });
    chatInput.value = '';
    fitChatInput({ reset: true });
    if (pendingAsk) {
      // This message answers the agent's question instead of starting a chat reply.
      socket.send(answerFrame(pendingAsk.id, prompt));
      status.textContent = `Answer sent to ${pendingAsk.source}`;
      setPendingAsk(null);
      return true;
    }
    startGeneration(prompt);
    return true;
  }

  const voice = new VoiceInput({
    onTranscript: (text) => {
      if (!sendPrompt(text, { via: 'voice' })) {
        chatInput.value = text;
        fitChatInput();
        status.textContent = 'Transcript ready · press Send when she is free';
      }
    },
    onStatus: (text) => { status.textContent = text; },
    onState: () => { updateMic(); updateLive(); onActivity?.(); },
  });

  function updateMic() {
    const recording = voice.state === 'recording';
    const live = Boolean(liveTalk && liveTalk.state !== 'off');
    chatMic.disabled = !micSupported() || live || !(recording || (voice.state === 'idle' && canSend()));
    chatMic.setAttribute('aria-pressed', String(recording));
    chatMic.classList.toggle('recording', recording);
    chatMic.textContent = recording ? '■ Stop' : voice.state === 'transcribing' ? '… Transcribing' : '🎤 Talk';
    chatMic.setAttribute('aria-label', recording ? 'Stop recording and send' : 'Talk to Yidhari (start voice input)');
  }

  /** #352: her fixed reply to "Hi Yidhari!", shown like the page-open greeting and spoken by the bridge. */
  function wakeGreeting() {
    if (socket?.readyState !== WebSocket.OPEN) return;
    if (busy) {
      // The bridge drops a wake line over a reply, so only nod: she heard you.
      onAction?.('nod-yes', 'chat');
      return;
    }
    const reply = wakeReply(wakes++);
    const body = addLine('yidhari');
    body.textContent = reply.text;
    greetingLine = body.parentElement;
    onGreeting?.(reply);
    socket.send(wakeFrame(reply));
  }

  liveTalk = createLiveTalk({
    openMicrophone: browserLiveMicrophone,
    transcribe: (wav) => requestTranscript(new Blob([wav], { type: 'audio/wav' })),
    // A wake phrase that carries a request goes straight to onMessage: no greeting, just a
    // nod, so you can see she heard you.
    onWake: ({ request }) => { if (request) onAction?.('nod-yes', 'chat'); else wakeGreeting(); },
    // Your full words, wake phrase included, are shown and sent (#352 feedback).
    // "Yidhari fifty-seven, …" carries an address: the router sends it to that sister (#353).
    onMessage: ({ text, address }) => {
      const sent = sendPrompt(text, { via: 'voice', address: address ?? null });
      if (!sent) {
        chatInput.value = text;
        fitChatInput();
        status.textContent = 'Heard you · press Send when she is free';
      }
    },
    onStatus: (text) => { status.textContent = text; },
    onState: () => { updateLive(); updateMic(); onActivity?.(); },
  });

  function updateLive() {
    const state = liveTalk.state;
    const live = state !== 'off';
    chatLive.disabled = !liveSupported() || (!live && (voice.state !== 'idle' || socket?.readyState !== WebSocket.OPEN));
    chatLive.setAttribute('aria-pressed', String(live));
    chatLive.classList.toggle('live', live);
    chatLive.textContent = {
      off: '🎙️ Talk with Yidhari',
      starting: '… Starting',
      waiting: '🔴 Live · say “Hi Yidhari”',
      listening: '🔴 Live · listening',
    }[state] ?? '🔴 Live';
    chatLive.setAttribute('aria-label', live ? 'Turn live talk off and release the microphone' : 'Talk with Yidhari hands-free (turn the microphone on)');
  }

  function startGeneration(prompt) {
    busy = true;
    button.disabled = true;
    setChatEnabled(false);
    socket.send(startFrame(prompt));
    status.textContent = 'Waiting for reply…';
  }
  let greeted = false;
  function connect() {
    socket = new WebSocket('ws://127.0.0.1:8765');
    socket.onopen = () => {
      status.textContent = 'Connected · ready';
      button.disabled = false;
      chatBar.hidden = false;
      setChatEnabled(true);
      updateLive();
      chatInput.focus();
      // Speech buffering (#278): this page's stored choice, or a query that changes nothing.
      socket.send(connectFrame(speechBuffering()));
      // Question rise fill (#314): likewise a stored choice, or a query.
      socket.send(voiceConnectFrame(questionPitchFill()));
      // #322: a new connection starts with the self-state sense off; say where it is.
      onConnected?.();
      // Page-open greeting (#72): once here, and the gate in main.js keeps it
      // to once per page load, so reconnects below never greet again.
      if (greeting && !greeted) {
        greeted = true;
        const body = addLine('yidhari');
        body.textContent = greeting.text;
        greetingLine = body.parentElement;
        onGreeting?.(greeting);
        socket.send(greetFrame(greeting));
      }
    };
    socket.onclose = () => {
      finishReply({ interrupted: true });
      // Do not reset the expression here: while the bridge is down this
      // close/reconnect cycle repeats and would keep forcing neutral.
      busy = false; setPendingAsk(null); onFinish(); button.disabled = true; voice.cancel(); setChatEnabled(false);
      if (liveTalk.state !== 'off') liveTalk.stop();
      updateLive();
      onDisconnect?.();
      routing.clear();  // their replies went with the connection
      setApproval(false);  // #372: approvals never carry over to a new connection
      status.textContent = 'Disconnected · retrying…';
      // onExpression('neutral', 1);
      setTimeout(connect, 2000);
    };
    socket.onerror = () => { status.textContent = 'Bridge unavailable'; };
    socket.onmessage = ({ data }) => {
      try {
        const event = JSON.parse(data);
        if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('Invalid event');
        onActivity?.();
        switch (event.type) {
          case 'start':
            busy = true; button.disabled = true; setChatEnabled(false);
            onStart(); reply = addLine('yidhari'); replySource = ''; status.textContent = 'Receiving…';
            replyTurn = turnOf(event).turn ?? null;
            if (replyTurn) bindTurn(replyTurn, reply.parentElement);
            break;
          case 'expression':
            if (!Object.hasOwn(catalog, event.name) || typeof event.weight !== 'number' || !Number.isFinite(event.weight)) throw new Error('Invalid expression');
            onExpression(event.name, Math.max(0, Math.min(1, event.weight))); break;
          case 'say':
            if (typeof event.text !== 'string') throw new Error('Invalid text');
            onText(event.text);
            if (reply) {
              replySource = (replySource + event.text).slice(-MAX_REPLY);
              renderMarkdown(reply, replySource);
              chatLog.scrollTop = chatLog.scrollHeight;
            }
            break;
          case 'action': {
            // Text-only bridge (#269): an action tag arrives as soon as it is parsed.
            const action = parseActionRef(event.name);
            if (!action) throw new Error('Invalid action');
            onAction?.(action.ref, 'chat'); break;
          }
          case 'filler':
            if (typeof event.id !== 'string' || !CLIP_ID.test(event.id) || !Object.hasOwn(catalog, event.expression) ||
              typeof event.weight !== 'number' || !Number.isFinite(event.weight)) throw new Error('Invalid filler');
            onFiller?.({ id: event.id, expression: event.expression, weight: Math.max(0, Math.min(1, event.weight)) }); break;
          case 'speak':
            // Only a generated ID crosses the socket; the renderer builds the clip URL itself.
            if (typeof event.id !== 'string' || !CLIP_ID.test(event.id) || !Object.hasOwn(catalog, event.expression) ||
              typeof event.weight !== 'number' || !Number.isFinite(event.weight) || typeof event.text !== 'string' ||
              (event.turn !== undefined && (typeof event.turn !== 'string' || !TURN_ID.test(event.turn))) ||
              (event.utterance !== undefined && (typeof event.utterance !== 'string' || !UTTERANCE_ID.test(event.utterance)))) throw new Error('Invalid speak');
            // #269: an invalid action is dropped; the clip still plays.
            // Only speech-safe actions ride on clips (the bridge checks too); a bad word index starts it with the clip.
            const action = event.action === undefined ? null : parseActionRef(event.action, ACTION_CATALOG, { speaking: true });
            const word = action ? actionWordOf(event.actionWord) : 0;
            onSpeak({ id: event.id, expression: event.expression, weight: Math.max(0, Math.min(1, event.weight)), text: event.text,
              ...(action ? { action: action.ref } : {}), ...(word ? { actionWord: word } : {}), ...turnOf(event),
              ...(event.utterance ? { utterance: event.utterance } : {}) });
            if (event.turn) turnSpoke(event.turn);
            break;
          case 'utterance':
            // #57: every clip of this agent utterance has been announced.
            if (typeof event.id !== 'string' || !UTTERANCE_ID.test(event.id) || !Number.isInteger(event.clips) ||
              event.clips < 1 || event.clips > MAX_CLIPS) throw new Error('Invalid utterance');
            onUtterance?.({ id: event.id, clips: event.clips }); break;
          case 'turn':
            if (event.greeting === true && greetingLine && typeof event.id === 'string' && TURN_ID.test(event.id)) {
              bindTurn(event.id, greetingLine);
              greetingLine = null;
            }
            // #327: the line's certainty level; unset or unknown is none.
            onTurn?.({ confidence: confidenceOf(event.confidence) }); break;
          case 'agent': {
            const agent = agentEvent(event, catalog);
            if (agent.kind === 'say') {
              show({ who: 'agent', kind: 'say', source: agent.source, text: agent.text, ...sisterIdOf(agent),
                ...confidenceField(agent) }, agent.turn);
              onAgentSay?.(busy);
            } else if (agent.kind === 'report') {
              show({ who: 'agent', kind: 'report', source: agent.source, status: agent.status, text: agent.text,
                ...sisterIdOf(agent), ...confidenceField(agent) }, agent.turn);
              onAgentSay?.(busy);
            } else if (agent.kind === 'ask') {
              show({ who: 'agent', kind: 'ask', source: agent.source, text: agent.text, ...sisterIdOf(agent) }, agent.turn);
              setPendingAsk({ id: agent.id, source: agent.source, ...sisterIdOf(agent) });
              status.textContent = `${agent.source} is asking · your next message answers`;
              onAgentSay?.(busy);
            } else if (agent.kind === 'ask-closed') {
              if (pendingAsk?.id === agent.id) {
                setPendingAsk(null);
                status.textContent = `${agent.source} stopped waiting for an answer`;
              }
            } else if (agent.kind === 'action') {
              onAction?.(agent.name, agent.source);
            } else {
              onAgentMood?.(agent.name, agent.weight);
            }
            break;
          }
          case 'notice':
            if (typeof event.text !== 'string') throw new Error('Invalid notice');
            show({ who: 'tool', text: event.text });
            status.textContent = event.text; break;
          case 'end':
            finishReply(); busy = false; onFinish(); button.disabled = false; setChatEnabled(true);
            status.textContent = 'Complete'; break;
          case 'error':
            if (typeof event.text !== 'string') throw new Error('Invalid error');
            finishReply({ interrupted: true }); busy = false; onFinish(); button.disabled = false; setChatEnabled(true);
            status.textContent = event.text; break;
          case 'settings':
            // The speech buffering mode the bridge is now using (#278).
            if (!BUFFERING_MODES.includes(event.speechBuffering)) throw new Error('Invalid settings');
            onSettings?.({ speechBuffering: event.speechBuffering }); break;
          case 'voice':
            // Opt-in voice options the bridge is now using (#314).
            if (typeof event.questionPitchFill !== 'boolean') throw new Error('Invalid voice');
            onVoice?.({ questionPitchFill: event.questionPitchFill }); break;
          case 'reset':
            // The bridge has forgotten every turn; clear what the user sees to match.
            busy = false; reply = null; replySource = ''; replyTurn = null; greetingLine = null; turns.clear();
            setPendingAsk(null); chatLog.replaceChildren(); history.clear(); views.clear(); updateViews();
            onReset?.(); onFinish();
            routing.clear();
            setApproval(false);  // #372: a new chat starts with approvals off
            button.disabled = false; setChatEnabled(true);
            status.textContent = 'New chat · ready'; break;
          case 'sisters': {
            // #353: who is listening now; the To picker follows.
            const list = parseSisters(event);
            chatAvailable = list.chat;
            updatePicker(list.sisters);
            for (const sister of list.sisters) if (sister.sister) views.rename(sister.sister, sister.label);
            updateViews(); break;
          }
          case 'routed': {
            const routed = parseRouted(event);
            const sent = routing.get(routed.ref);
            if (!sent) break;
            routing.delete(routed.ref);
            // #387: once she has it, your message joins her conversation.
            if (!undelivered(routed) && routed.sister) {
              if (sent.entryId) history.setSister(sent.entryId, routed.sister, routed.label);
              views.note({ who: 'you', sister: routed.sister, sisterLabel: routed.label });
              if (sent.line?.parentElement) fileLine(sent.line, routed.sister);
              updateViews();
            }
            status.textContent = routedStatus(routed, { address: sent.address });
            if (undelivered(routed) && !chatInput.value) {
              // Nobody got it: the words come back, ready to send again.
              chatInput.value = sent.text;
              fitChatInput();
            }
            break;
          }
          default: throw new Error('Unknown event');
        }
      } catch (error) { console.warn('Dropped invalid bridge message', error); }
    };
  }
  button.addEventListener('click', () => {
    if (!busy && socket?.readyState === WebSocket.OPEN) {
      startGeneration(null);
    }
  });
  chatNew.addEventListener('click', () => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(resetFrame(chatTurns()));
  });
  chatSave?.addEventListener?.('click', () => {
    try {
      const blob = new Blob([history.exportFile()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `yidhari-chat-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click?.();
      URL.revokeObjectURL?.(url);
      status.textContent = 'Chat saved as JSON';
    } catch { status.textContent = 'Could not save the chat as JSON'; }
  });
  chatImport?.addEventListener?.('click', () => chatImportFile?.click?.());
  chatImportFile?.addEventListener?.('change', async () => {
    const file = chatImportFile.files?.[0];
    chatImportFile.value = '';
    if (!file) return;
    if (reply) { status.textContent = 'Finish the current reply before importing a chat.'; return; }
    if (typeof win?.confirm === 'function' && !win.confirm('Replace the current chat with the imported one?')) return;
    try {
      showImported(history.importFile(await file.text()));
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Could not import that chat file.';
    }
  });
  chatBar.addEventListener('submit', (event) => {
    event.preventDefault();
    sendPrompt(chatInput.value.trim());
  });
  chatInput.addEventListener('input', () => fitChatInput());
  chatInputResizer.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || chatInput.disabled) return;
    event.preventDefault();
    chatInputSized = true;
    const startY = event.clientY;
    const startHeight = chatInput.getBoundingClientRect().height;
    // The chat bar may be in the pop-out window; ask its own document.
    const page = chatInput.ownerDocument;
    const maxHeight = Number.parseFloat(page.defaultView.getComputedStyle(chatInput).maxHeight);
    chatInputResizer.setPointerCapture(event.pointerId);
    page.body.classList.add('chat-input-resizing');
    function move(next) {
      const limit = Number.isFinite(maxHeight) ? maxHeight : startHeight + 320;
      const height = Math.min(limit, Math.max(38, startHeight + next.clientY - startY));
      chatInput.style.height = `${height}px`;
      chatInput.style.overflowY = chatInput.scrollHeight > chatInput.clientHeight + 1 ? 'auto' : 'hidden';
    }
    function stop() {
      chatInputResizer.removeEventListener('pointermove', move);
      chatInputResizer.removeEventListener('pointerup', stop);
      chatInputResizer.removeEventListener('pointercancel', stop);
      page.body.classList.remove('chat-input-resizing');
    }
    chatInputResizer.addEventListener('pointermove', move);
    chatInputResizer.addEventListener('pointerup', stop);
    chatInputResizer.addEventListener('pointercancel', stop);
  });
  chatInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    sendPrompt(chatInput.value.trim());
  });
  chatMic.title = micSupported() ? '' : 'Voice input needs microphone recording support in this browser';
  chatMic.addEventListener('click', () => voice.toggle(canSend()));
  updateMic();
  chatLive.title = liveSupported() ? '' : 'Live talk needs microphone and AudioWorklet support in this browser';
  chatLive.addEventListener('click', () => {
    if (liveTalk.state !== 'off') liveTalk.stop();
    else if (voice.state === 'idle') liveTalk.start();  // one recorder at a time
  });
  updateLive();
  // #105: rebuild the log saved before a refresh. Display only: no speech,
  // moods, tools or open questions, and the bridge's memory starts fresh.
  const saved = history.load();
  restoreViews(saved.entries);
  saved.entries.forEach((entry, index) => {
    const line = renderEntry(entry, { restored: true });
    if (entry.turn) {
      bindTurn(entry.turn, line, history.entries[index]?.id ?? null, true);
      addReplayButton(entry.turn);
    }
  });
  if (saved.damaged) addNote(DAMAGED_NOTE);
  if (saved.entries.length) addNote(RESTORED_NOTE);
  win?.addEventListener?.('pagehide', () => finishReply({ interrupted: true }));
  if (bridge) {
    connect();
  } else {
    // Show the chat bar, disabled, so the layout matches the live page.
    button.disabled = true;
    chatBar.hidden = false;
    chatInput.placeholder = 'Bridge off (test page)';
    setChatEnabled(false);
    status.textContent = 'Bridge off (test page)';
  }
  return {
    /** #352: she started or stopped speaking; live talk mutes its microphone path meanwhile. */
    setSpeaking(speaking) {
      liveTalk.setSpeaking(speaking);
    },
    /** Confirm an agent utterance's playback to the bridge (#57). */
    sendPlayback(id, state, counts = null) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(playbackFrame(id, state, counts));
    },
    /** @returns {boolean} Whether the bridge socket is open. */
    isConnected: () => socket?.readyState === WebSocket.OPEN,
    /** Tell the bridge whether the self-state sense is on (#321 rule 4); false while not connected. */
    sendSenses(enabled) {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(sensesFrame(enabled));
      return true;
    },
    /** Send the avatar's state snapshot (#322); false while not connected. */
    sendState(state) {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(stateFrame(state));
      return true;
    },
    /** Send a new speech buffering choice (#278); it applies from the next reply. */
    setSpeechBuffering(mode) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(settingsFrame(mode));
    },
    /** Switch the question rise fill (#314): true, false or null for the launch flag. */
    setQuestionPitchFill(value) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(voiceFrame(value));
    },
    /** Enable the replay buttons only while speech is idle and no reply is streaming. */
    setReplayEnabled(enabled) {
      replayEnabled = Boolean(enabled);
      for (const record of turns.values()) {
        if (record.button && !record.final) record.button.disabled = !replayEnabled;
      }
    },
    /** The bridge pruned this turn's audio. */
    turnGone: (turn) => finalTurn(turn, 'Too old to replay'),
    /** This turn's folder holds no clips. */
    turnEmpty: (turn) => finalTurn(turn, 'No audio to replay'),
  };
}
