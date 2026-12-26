# Conversation history

Yidhari remembers earlier turns of the current chat, so a follow-up like
"say another one" keeps the topic. Her memory lasts for one browser connection
only. The chat log on screen survives a page refresh and closing the tab (see
[Chat log after a refresh or close](#chat-log-after-a-refresh-or-close)), but her
memory does not.
Nothing is saved across bridge restarts and there is no long-term memory. Full
persistence is tracked in #141.

## How it works

The bridge keeps an ordered list of completed user/assistant pairs for each
WebSocket connection. Each request to llama-server contains:

```text
system prompt  →  earlier pairs (oldest first)  →  newest user message
```

- Typed prompts, voice transcripts and the **Start default response** button
  (which uses `--prompt`) all go through this same path.
- Assistant turns are stored as the raw reply, emotion tags included, so her
  mood style stays consistent. Reasoning (`reasoning_content`) is never stored.
- Earlier turns are context for the model only. The browser receives, shows and
  speaks just the newest reply; old text is never spoken again.

## What gets remembered

A pair is stored only after the model stream finishes with `[DONE]`. The user
message and the reply are stored together, so roles always alternate.

| Outcome                                   | Stored?                       |
| ----------------------------------------- | ----------------------------- |
| Reply completed                           | ✅ prompt and reply           |
| Upstream error, or stream ends without `[DONE]` | ❌ neither (partial text dropped) |
| Cancelled by **New chat** or disconnect   | ❌ neither                    |
| Prompt sent while she is busy (ignored)   | ❌ neither                    |

If speech synthesis fails after the text finished, the reply is still stored,
because the full text already reached the chat log.

## Context window and trimming

The bridge works out the model's context window once per connection:

1. `--context-tokens N`, if given. It must be at least **65,536** (64K).
2. Otherwise `GET {--llama-url}/props` → `default_generation_settings.n_ctx`
   (per-slot size, so `-np` is already accounted for).
3. If that fails, the 64K default is assumed and a warning is logged.

If the server reports less than 64K, the server's value is used, because sending
more than the server holds would fail. A warning suggests raising `-c`.

The history budget is the window minus `max_tokens` (2,048 reserved for the
reply) and a safety margin. Tokens are estimated as UTF-8 bytes ÷ 3, which
over-counts English and counts CJK and emoji as at least a token per character.

When history goes over budget, the oldest whole pairs are dropped until it fits
in 75% of the budget. Trimming further than needed keeps the start of the
prompt unchanged for the next few turns, so llama-server can reuse its prompt
cache instead of reprocessing everything. The system prompt and newest message
are always kept, even when that leaves no room for any history. A hard limit of
100 pairs also caps the bridge's memory use.

If llama-server still rejects a request as too large
(`exceed_context_size_error`), the bridge drops the older half of history and
retries once. If it fails again, she shows an error and nothing is stored.

## New chat and reconnects

- **New chat** (in the chat box bar) sends `{"type":"reset"}`. The bridge cancels
  any reply in progress, forgets all turns and answers `{"type":"reset"}`. The
  browser then clears the chat log and stops any speech still playing.
- Each connection has its own history, so two tabs never share memory.
- A reconnect (bridge restart, network blip, page reload) starts a fresh
  conversation. Old bubbles stay on screen after a blip or a reload, but the
  model no longer sees them. Press **New chat** to clear them.

## Chat log after a refresh or close

The renderer saves the visible chat log in the browser's `localStorage`
(`yidhari.chat-log.v1`) and rebuilds it when the page loads, before the bridge
connects (#105, #154). It comes back after a refresh and after the tab or the
browser is closed and reopened. This is **display only**:

- Saved: your messages, her replies, agent say, ask and report bubbles (with the
  full report text), and tool notices. The raw text is kept, so restored bubbles
  go through the same Markdown rendering as live ones.
- Not saved: the page-open greeting, so refreshing doesn't pile up greetings.
- Restoring plays no speech, changes no mood, runs no tools and sends nothing to
  the bridge. A restored agent question is shown as no longer waiting, and your
  next message starts a normal chat reply.
- Her memory starts fresh. A note under the restored bubbles says she won't
  remember them in new replies.
- Spoken bubbles keep their **▶ Replay** button (#152). It plays while that
  turn's audio is still on disk, and reads **Too old to replay** once the
  bridge's cap has removed it.
- A reply that is still streaming when the page unloads, the bridge drops or an
  error arrives is saved with its partial text and labelled **interrupted**.
- **New chat** clears the saved log as well.
- The saved log keeps the latest 200 entries and at most 1,000,000 characters.
  The oldest entries go first, except that each sister's newest 40 are spared
  while a bigger conversation still has entries to give (#387). So a chatty
  sister can't push a quiet one out. When every conversation is down to 40,
  the oldest go first again, and the caps always hold.
- **Filed by sister (#387).** A listening sister's say, ask and report entries
  keep `sister`, her stable ID from the bridge (16 hex digits, a hash: never a
  session or resume ID). Your message gets `sister` and `sisterLabel` only
  once the bridge's `routed` reply confirms she got it (`sent`, `queued` or
  `answered`). An answer to her `ask` is filed with her too. Undelivered
  messages, chat replies, tool notices and entries saved before #387 have no
  `sister`: they show under All only, and are never matched to a sister by
  guessing from a label.
- On screen, the log keeps at most 200 bubbles (`MAX_LOG_LINES` in
  `renderer/bridge-client.js`, #24). Within a long session the oldest bubbles
  are removed from the page first, so the DOM — and scrolling — stays bounded
  no matter how long she runs. The reply still streaming and the greeting
  waiting for its spoken turn are never removed mid-flight, and a removed
  bubble's replay record goes with it.
- Every renderer tab on this browser profile shares one saved log. Before each
  save, a tab reads the latest log, so two open tabs add to it instead of
  overwriting each other. Each tab shows what it had at load plus its own new
  bubbles. **New chat** in one tab clears the saved log for all of them.
- A log saved in `sessionStorage` by an earlier version is moved over once, the
  first time the page loads after the upgrade.
- If storage is blocked or full, the chat works as before and just isn't saved.
  Invalid saved entries are skipped with a notice when restoring. Before saving,
  valid entries from other tabs are still kept even if the shared log contains
  invalid entries. If the whole log cannot be parsed or its format is unsupported,
  the tab keeps its own copy and the next save replaces the unreadable log.

## Saving and importing the chat as JSON (#192)

The chat box bar has **Save chat** and **Import chat** buttons, so a
conversation can leave this browser profile as a file and come back later —
on this machine or another one.

- **Save chat** downloads `yidhari-chat-YYYY-MM-DD.json`, built locally from
  the saved log. Nothing is uploaded. The file is the storage shape plus a
  timestamp: `{"version": 1, "exportedAt": "…", "entries": […]}`. Internal
  entry ids are not written; spoken-turn ids are, so replay can find audio
  that is still on disk. The audio itself is never in the file.
- **Import chat** asks for confirmation, then replaces the current log with
  the file's entries and saves that as the log. It refuses while a reply is
  still streaming. Importing is **display only**, exactly like restoring
  after a refresh: nothing is sent to the bridge or the model, no speech or
  moods play, and the note under the bubbles still applies — she won't
  remember imported text in new replies. Restored agent questions are no
  longer waiting. Imported bubbles keep **▶ Replay** only where that turn's
  audio is on this machine; otherwise they read **Too old to replay**.
- Files are untrusted input. Only entries that pass the same cleaning rules
  as saved data are kept (known roles, agent kinds and report states, hex
  turn ids); the rest are dropped and the damaged-log note shows. Files
  larger than 2,000,000 characters are rejected before parsing, files that
  are not JSON or not `version: 1` are rejected outright, and the usual
  200-entry / 1,000,000-character caps and the per-sister floor apply after
  import. Files saved before #387 load unchanged; a malformed `sister` is
  dropped and the entry kept.
  Imported Markdown goes through the same safe renderer as live bubbles —
  never raw HTML.
- The file is plaintext chat, including full agent reports. Store it like
  any other transcript.

## Security note 🛡️

With memory, a successful prompt injection or jailbreak persists for the rest of
the conversation instead of ending with the turn. Only your own messages and
her completed replies are ever stored. **New chat** or a reconnect wipes the
slate. Her history stays in bridge memory only and is never written to disk.
The on-screen log in `localStorage` is never sent back to the model. It stays
in the browser profile, on disk, until **New chat** clears it or you clear the
site's data. Treat the chat log, including full agent reports, like any other
saved page data in that profile. Restoring the model's memory as well, with
bridge-owned storage, is
[#141](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/141).

## Example llama-server setup

The reference setup runs `-c 131072 -np 1`, which gives a 128K window for one
conversation:

```bash
llama-server -m model.gguf --host 127.0.0.1 --port 8080 -c 131072 -np 1
```

With `-np 2` each slot gets half (64K). Use `--context-tokens` only if `/props`
is unavailable, for example with a different OpenAI-compatible server.
