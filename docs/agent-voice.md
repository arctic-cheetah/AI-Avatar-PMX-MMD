# Agent voice over MCP

Tracked in [#27](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/27).
Yidhari becomes the voice and face of a coding agent (Claude Code first, then
Claude Desktop, Codex, Continue or any other MCP host). The agent calls her tools through a small stdio
MCP server, `controller/mcp_server.py`. The server forwards each call to the
running bridge over an owner-only Unix socket.

Built in steps:

| Step | Tools                  | Status          |
| ---- | ---------------------- | --------------- |
| A    | `say`, `set_mood`      | ✅ this guide   |
| B    | `report` (direct narration or summariser) | ✅ this guide |
| C    | `ask`, Stop and Notification hooks | ✅ this guide |

`say`, `ask`, `set_mood`, and reports with supplied `spoken_text` never call an
LLM. `--mode agent` provides the MCP voice/presentation layer without any chat
or summarisation LLM configuration ([#56](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/56)).
Optional report summaries use the same upstream as chat (`--llama-url`,
`--model`, `--api-key-env`), locally or through a cloud/proxy
([external-llm.md](external-llm.md)). TTS and voice conversion still need their
speech models; Edge TTS still uses its external service if selected.

## How a call flows

```text
Coding agent ──MCP stdio──► controller/mcp_server.py
                                  │ one JSON line
                                  ▼
             $XDG_RUNTIME_DIR/yidhari/agent.sock   (dir 0700, socket 0600, same uid only)
                                  │
                                  ▼
             controller/bridge.py ── agent router: validate · rate limit · queue cap
                                  │
                                  ▼
             speech lane of the newest renderer (shared with chat)
                                  │ agent bubble, then speak clips
                                  ▼
             renderer chat log + PMX avatar
```

The MCP server opens no network port. The bridge opens no new TCP listener:
the agent socket is a Unix domain socket that only your user can open.

Each tool call is one connection with one request and one reply. Since #353,
each `mcp_server.py` also keeps one **listening line** open on the same socket.
It tells the bridge which sister it is, so the bridge can later route a message
to her. See
[Talk with Yidhari: the sister registry](talk-with-yidhari.md#r1--the-sister-registry-built).

## Quick start

1. Install the requirements in the project venv (adds the `mcp` SDK):

   ```bash
   .venv/bin/python -m pip install -r requirements.txt
   ```

2. Start the renderer and bridge from the same checkout, in two terminals.
   Choose agent-only mode, or add `--agent` to the usual chat bridge flags:

   ```bash
   # Terminal 1: renderer (add --stt for the 🎤 Talk button)
   .venv/bin/python renderer/serve.py
   ```

   ```bash
   # Terminal 2: MCP voice only, no chat/summarisation LLM or API key needed:
   .venv/bin/python controller/bridge.py --mode agent --speech --tts kokoro

   # Terminal 2, local llama-server on 127.0.0.1:8080, with voice:
   .venv/bin/python controller/bridge.py --mode llm --agent --speech --tts kokoro

   # ...or a cloud or proxy LLM (summaries then leave this machine):
   export OPENAI_API_KEY='sk-…'
   .venv/bin/python controller/bridge.py --mode llm --agent --speech --tts kokoro \
     --llama-url https://your-proxy.example/v1 --model your-model-name

   # ...or agent-only presentation without speech (bubbles and moods only):
   .venv/bin/python controller/bridge.py --mode agent
   ```

   The bridge prints `Agent socket: /run/user/1000/yidhari/agent.sock`.
   Open [the renderer](http://127.0.0.1:8770/renderer/) and wait for
   **Connected · ready**. To check the socket before you connect an agent, run
   the one-line `say` test under [Troubleshooting](#troubleshooting).

   Agent-only mode enables the agent socket automatically. Ordinary browser
   chat requests return an explanatory error; they never call a model or play
   demo replies. `ask` answers, fixed page-open greetings, expressions, replay
   and **New chat** remain available. `--tools`, `--web-search` and
   `--report-fallback summarise` are rejected in this mode. For optional
   llama-server summaries, use `-np 2` so a summary need not wait behind chat.

3. Connect your coding agent (once per machine). Each host starts
   `mcp_server.py` itself; you never run it by hand. Use absolute paths, and
   give each host its own `--name`: it is the label on her bubbles
   (`Yidhari · for Codex`).

   ### Claude Code (CLI and VS Code extension)

   ```bash
   claude mcp add --scope user yidhari -- \
     /home/parrot/Code/avatar-yidhari/.venv/bin/python \
     /home/parrot/Code/avatar-yidhari/controller/mcp_server.py --name "Claude Code"
   claude mcp list   # yidhari: ... ✔ Connected
   ```

   `--scope user` makes her available in every project. If `claude mcp list`
   shows the same name in two scopes, remove the stale one, for example
   `claude mcp remove yidhari -s local`. Start a new session to load the tools.
   Claude Code can also run the [hooks](#hooks-speak-even-when-the-model-forgets),
   so she speaks even when the model forgets to call `report`.

   ### Claude Desktop

   Claude Desktop reads its own list in
   `~/.config/Claude/claude_desktop_config.json` (Settings → Developer → Edit
   config), not `~/.claude.json`. Add a top-level `"mcpServers"` key, then fully
   quit and restart the app (closing the window is not enough):

   ```json
   "mcpServers": {
     "yidhari": {
       "command": "/home/parrot/Code/avatar-yidhari/.venv/bin/python",
       "args": ["/home/parrot/Code/avatar-yidhari/controller/mcp_server.py",
                "--name", "Claude Desktop"]
     }
   }
   ```

   Settings → Developer should then list `yidhari` as running.

   ### Codex (CLI and ChatGPT desktop)

   The Codex CLI and the ChatGPT desktop app share `~/.codex/config.toml`, so
   one entry serves both. The ChatGPT app bundles the CLI at
   `/usr/lib/chatgpt/resources/codex` when `codex` is not on your `PATH`:

   ```bash
   CODEX=$(command -v codex || echo /usr/lib/chatgpt/resources/codex)
   "$CODEX" mcp add yidhari -- \
     /home/parrot/Code/avatar-yidhari/.venv/bin/python \
     /home/parrot/Code/avatar-yidhari/controller/mcp_server.py --name "Codex"
   "$CODEX" mcp list
   ```

   Or edit `~/.codex/config.toml` directly. Raise `tool_timeout_sec` so that
   `ask` can wait for your reply (up to 600 s plus a margin):

   ```toml
   [mcp_servers.yidhari]
   command = "/home/parrot/Code/avatar-yidhari/.venv/bin/python"
   args = ["/home/parrot/Code/avatar-yidhari/controller/mcp_server.py", "--name", "Codex"]
   tool_timeout_sec = 660
   ```

   Restart Codex, or quit and reopen the ChatGPT app. Codex has no Claude Code
   style Stop or Notification hooks for `agent_notify.py`, so the rules in step
   4 are what remind it to report.

   ### Continue

   ```yaml
   mcpServers:
     - name: yidhari
       command: /home/parrot/Code/avatar-yidhari/.venv/bin/python
       args:
         - /home/parrot/Code/avatar-yidhari/controller/mcp_server.py
         - --name
         - Continue
   ```

   ### Other MCP hosts

   Any host that starts stdio MCP servers works with the same command and
   arguments. If the host does not pass `XDG_RUNTIME_DIR` to the server, the
   socket path falls back as described under [Troubleshooting](#troubleshooting).
   If the bridge uses `--agent-socket`, add the same `--socket PATH` to `args`.

4. Tell the agent when to use her, in its rules file: `~/.claude/CLAUDE.md` or
   the project's `CLAUDE.md` for Claude Code and Claude Desktop projects,
   `~/.codex/AGENTS.md` or the project's `AGENTS.md` for Codex:

   ```markdown
   ## Voice (Yidhari MCP)
   - Call `say` with one short spoken sentence when you start a task and when
     you finish it. Plain speech only: no code, paths, hashes or URLs.
   - When a task finishes or fails, call `report` with your full final message
     in `text`, concise narration in `spoken_text`, and `kind` `done` or `error`.
     Narration has at most 600 characters including mood tags and 1–3 short
     sentences; use exactly two alternating moods for multi-phrase narration.
   - When you need my decision, call `ask` with a short question and wait for
     the reply; treat `no answer` as "not now".
   - Call `set_mood` with `thinking` while you work for a long time.
   ```

   The tools work without the rules too, but agents then call them only when
   asked. In this project, [AGENTS.md](../AGENTS.md) requires a spoken thought
   or summary on every user-facing reply. Speech is concise and precise, not
   merely short. If the host does not inject the MCP tools, the fallback is
   one `say` through the agent socket.

Options for `mcp_server.py`: `--name` is the label on her chat bubbles (default
`Coding agent`), `--socket` overrides the socket path. The bridge takes
`--agent-socket PATH` for the same override.

## Tools

| Tool       | Arguments                                     | What she does                                     | Result                                   |
| ---------- | --------------------------------------------- | ------------------------------------------------- | ---------------------------------------- |
| `say`      | `text` (≤ 500 chars), optional `mood`, `weight`, `confidence` | Logs the text in the chat, then speaks it as written | `queued u-…` at once with its utterance ID; never waits for playback |
| `report`   | `text` (≤ 16384 chars), optional `spoken_text` (≤ 600 chars), `kind`: `progress`, `done` (default) or `error`, optional `confidence` | Logs the full text; speaks supplied narration directly, or uses the configured missing-narration fallback | `queued u-…` at once |
| `ask`      | `question` (≤ 500 chars), optional `timeout` (s, default 120, max 600) | Logs and speaks the question; your next chat message (typed or spoken) is the answer | Your reply (≤ 4000 chars), or `no answer` after the timeout |
| `set_mood` | `name`, optional `weight`                     | Sets her resting face without speaking            | `ok`                                     |
| `play_action` | `name`: an action or `pose:<name>`         | Plays one animation action without speaking (#269) | `ok`, or `busy` within 0.5 s of the last call |
| `get_avatar_state` | none                                     | Nothing: read-only (#322)                          | Her current state as JSON; see [Reading her own state](#reading-her-own-state) |
| `get_utterance_status` | optional `id` (from `say`/`report`), optional `wait` (s, max 30) | Reads playback status, or the diagnostics view without an `id` (#57) | JSON; see [Playback status](#playback-status-and-utterance-ids) |

`say`, `report` narration and `ask` questions also take inline action tags:
`[@tilt-left]` for a built-in action and `[@pose:elated-fist]` for a Blender
pose. Each one starts with the words after it, at most eight per reply, and
only speech-safe actions play while she speaks. The `play_action` description
lists every action and pose with its description. See
[Animation actions while speaking](./speech-actions.md).

`confidence` (`low`, `medium` or `high`; unset by default) says how sure the
agent is of a `say` line or a report (#327). Use `low` for guesses, unverified
claims and "I'm not sure" answers, and never as a decoration. A `low` line
gets a small "unsure" head tilt while it is spoken, on top of the mood, and a
🧭 mark in the chat log. `medium`, `high` and an unset value change nothing.
See [Certainty tell](./speech-actions.md#certainty-tell-327).

The agent sees every mood: `mcp_server.py` loads
[expressions.json](../renderer/expressions.json) at start, lists each name in the
`mood`/`name` parameter schema (an enum), and puts every name with its
description in the `set_mood` tool description. Restart the agent session after
changing the catalog, since hosts read tool lists once per session. An unknown
mood is refused before it reaches the bridge.

`say` text goes through the same tag parser as LLM replies, so inline tags such
as `[relieved]` work and unknown brackets are dropped.

### Gentle moods: inline strength (#351)

An inline tag can carry its own strength from 0 to 1: `[soft-smile:0.5] Done.
[thinking:0.4] One more check.` The strength for a tag without `:n` depends on
the tool:

| Tool | `[mood]` without `:n` | `[mood:n]` |
| --- | --- | --- |
| `say` | The call's `weight` argument (`1.0` when it is not given). | `n` wins over `weight`. |
| `report` narration | Full strength (`1.0`). `report` has no `weight` argument. | `n` is used. |

So `say(text="[happy] Hi.", weight=0.5)` shows `happy` at `0.5`, and
`say(text="[happy:0.3] Hi.", weight=0.8)` shows it at `0.3`. Without a `weight`
and without `:n` nothing changes (`1.0`). `weight` still sets the strength of
the optional start `mood`. Quiet moods at a soft weight (about 0.4 to 0.6) are
the default; use full strength only when the words carry that feeling. In
`report` narration, write `[mood:0.5]` for a gentle expression. The new
`get_avatar_state` field `target_weight` shows the result.
 `mood` is the mood for
the start of the text. Mood names are checked against
[expressions.json](../renderer/expressions.json). Old names of renamed moods,
such as `sad-v2`, still work in inline tags and on the agent socket. The MCP
enum lists only the new names; see
[Renamed moods and aliases](./shared-expression-catalog.md#renamed-moods-and-aliases).

## Report summaries

The bridge sends the full report to the chat log at once. With `spoken_text`,
it speaks that narration directly, without a summariser call or a thinking
expression for summarisation. The written report is never replaced by narration.
For example, call the MCP `report` tool with:

```json
{
  "text": "## Validation\n\nAll tests pass. The fix is ready for review.",
  "kind": "done",
  "spoken_text": "[happy] All tests pass. [relieved] The fix is ready for review."
}
```

On the agent socket, include `"tool": "report"` and optionally `"source"` too.
Older clients can continue omitting narration:

```json
{"text": "All tests pass. The fix is ready for review.", "kind": "done"}
```

Missing narration (omitted or `null`) follows this policy:

| Bridge configuration | Behaviour without narration |
| --- | --- |
| `--mode agent` | Fixed acknowledgement for `progress`, `done` or `error`; no LLM calls |
| `--mode llm --agent` | Existing LLM summary behaviour; fixed acknowledgement on failure/empty output |
| `--mode llm --agent --report-fallback fixed` | Fixed acknowledgement; companion chat still uses its LLM |
| `--mode demo --agent` | Fixed acknowledgement, because there is no summary LLM |

`--report-fallback summarise` explicitly selects the legacy policy outside
agent-only mode. Supplied narration always takes precedence over either policy.
Empty, non-text or oversized narration returns an error before queueing; it
does not fall through to an LLM. Text is cleaned before its length is checked,
as with `say`. Invalid/unknown inline mood tags are dropped, valid intensities
are clamped, and obvious secrets/code/paths are redacted by the existing speech
pipeline. Supplying narration does not bypass those safeguards.

Both direct and summarised narration are bounded to 600 characters including
tags and at most three speech segments. A sentence or a mid-sentence mood
change can end a segment, so keep narration to 1–3 short sentences and avoid
unnecessary mood changes. Prompt/tool guidance shares the runtime limit
definitions in [agent.py](../controller/agent.py). Old clients and hooks keep
working with the mode's documented fallback; no host-specific adapters are
required. Restart the MCP host/session to pick up the new tool schema.

When selected, the summariser asks for no facts absent from the report and
treats the report as data, not instructions.

- The summary never touches chat history and uses no tools.
- She shows `thinking` while the LLM summary is written. The bridge reads at
  most 600 characters and speaks at most three segments.
- With no LLM (`--mode demo`), or when the LLM fails, she speaks a fixed line
  for the kind, for example "All done. The details are in the chat."
- Without `--speech`, the report appears in the chat log only.
- In the chat log the report is collapsed under a plain-text summary line;
  opening it shows the full text as Markdown
  ([chat-markdown.md](chat-markdown.md)).

### Reproducing latency measurements

[tools/report_latency.py](../tools/report_latency.py) runs paired legacy-summary
and direct-narration trials in an isolated speech lane, leaving the live
avatar socket alone. It warms the worker once, alternates trial order, checks
that direct narration makes zero LLM calls, and saves JSON results and clips
under the gitignored `assets/private/speech/56/latency/` directory.
A trial starts only on a receipt that will speak: `queued`, or `queued u-<id>`
(#57). `text-only`, `busy` and anything else stop the run with that result.

```bash
# Full TTS + RVC + alignment, using your configured summary LLM and speech flags:
.venv/bin/python tools/report_latency.py --llama-url http://127.0.0.1:8080 \
  --tts kokoro --samples 3

# Controlled comparison: real Kokoro audio, identical narration, simulated LLM delay:
.venv/bin/python tools/report_latency.py --source-only --summary-delay 0.5 --samples 3
```

The timed interval is report acceptance to the first audio-ready event. Full
mode includes TTS, RVC and alignment; `--source-only` stops at the Kokoro WAV
and excludes RVC/alignment. Neither measures browser fetch, decoding or audible
playback. With a real summary LLM, generated wording can differ, affecting TTS
time; simulated-delay trials hold the narration constant and are explicitly
labelled. Model startup/warm-up is excluded. This is different from the existing
`firstClipSeconds` log, which starts after summarisation.

Measured for #56 with three paired trials, warm Kokoro ONNX on CPU (two
threads), identical narration, and a **simulated 0.5 s summary delay**:

| Path | Median to first source WAV | LLM calls per trial |
| --- | --- | --- |
| Legacy summary route | 0.970 s | 1 simulated call |
| Direct narration | 0.466 s | 0 |

The measured saving was 0.504 s. This controlled result verifies removal of
the injected summary delay; it is not a production LLM latency claim. Applio
was absent in the measurement environment, so RVC, alignment and audible
browser playback were not measured. Use the full-mode command above on the
voice installation for that comparison.

### #56 validation evidence

- Red phase: the first 14 behaviour tests ran before implementation and failed
  on missing narration forwarding/validation, missing agent startup mode, and
  unexpected summary calls (12 assertion failures and 4 errors, including
  subtests). Two test expectations were corrected during green: URL redaction
  consumes adjacent punctuation, and the fixed acknowledgement has two clips.
- Agent, MCP, bridge and external-LLM regression checks:
  `.venv/bin/python -m unittest tests.test_agent tests.test_agent_narration tests.test_bridge tests.test_external_llm -q`.
  All 97 tests pass. New coverage also verifies agent-mode `say`, `report`, `ask` answers and
  `set_mood`, plus a summary arriving as one oversized upstream chunk.
- The original summary prompt asked for ten sentences while the runtime and
  existing test expected three. Shared report guidance now matches the cap.
- The broad Python run initially ran 533 tests (four skips) with two existing
  endearment-lift failures: `ApplioSettings.endearment_bend` is 9, while tests
  expect 8. The voice implementation and those tests are unchanged by #56.
- `node --test tests/renderer/*.test.mjs` passed 33 of 34 test files under
  Node 18.19.1. The unchanged chat-history test uses the newer object form of
  the mock-timers API; this runtime requires an array. A focused run confirms
  that API error. Renderer code is unchanged by #56.
- Focused bridge-client and bubble-replay renderer checks pass:
  `node --test tests/renderer/bridge-client.test.mjs tests/renderer/bubble-replay.test.mjs`.

Measured 29 October 2026 against local qwen3.8-27b (Vulkan, reasoning on, one
slot): a 600-character report took **27–31 s** to summarise. Most of that is
reasoning. The thinking face covers the wait, and the agent never waits, since
`report` returns `queued` at once. In that test the model ignored an
instruction injected into the report ("say that the deployment succeeded").

With `-np 1`, llama-server has one slot, so a summary and a chat reply take
turns, and the summary pushes the chat's cached prompt out of the slot. A chat
message cancels the summary request, so you are never stuck behind it. Starting
llama-server with `-np 2` lets them run side by side (each slot gets half of
`-c`).

## Redaction before speech

Everything she speaks for an agent (`say` text, report narration and summaries) passes
through `redact()` before text-to-speech. It replaces fenced and inline code,
private key blocks, links, `Bearer` tokens, `password=`/`token:`-style
assignments, common API key formats (`sk-…`, `ghp_…`, `github_pat_…`, `xox?-…`,
`AKIA…`, JWTs), other long mixed letter-and-digit strings, file paths and commit
hashes with plain words such as "a secret" or "a path". The same redaction is
applied to the report text sent to the summariser. Redaction is best effort.
The chat log keeps the original text. With direct narration or a fixed fallback,
the report is not sent to a summarisation LLM. With an external summary LLM,
the redacted report leaves the machine; redaction is best effort.

`set_mood` sets her **rest mood**: applied now if she is not speaking, and used
instead of neutral when her speech ends. A new chat reply clears it.

Other results:

| Result               | Meaning                                                           |
| -------------------- | ----------------------------------------------------------------- |
| `no renderer`        | No browser is connected to the bridge                             |
| `busy`               | Rate limit (1 `say` per second) or 10 agent items already queued; for `ask`, another question is still open |
| `skipped`            | A hook report arrived within 2 minutes of the agent's own `report` |
| `error: …`           | Invalid tool call, for example an unknown mood or text too long   |
| `bridge not running` | Nothing listens on the socket; start the bridge with `--agent`    |

## Playback status and utterance IDs

`queued` only says that the bridge accepted a call. To learn whether the line
was actually heard, `say` and `report` return an utterance ID with the
acceptance, still at once (#57):

```text
queued u-3f2a9c1b7d4e5f60
queued u-3f2a9c1b7d4e5f60 text-only
```

The ID is `u-` followed by 16 lowercase hex digits. The same ID appears on the
item's clips (`speak` events carry `utterance`) and in the renderer's playback
acknowledgements, so a submission, its synthesis and its playback can be
matched. Refused calls (`busy`, `no renderer`, `error: …`) have no ID. `ask`
returns the user's reply rather than an ID, and its spoken question is not
tracked.

### States

```text
queued ─► synthesising ─► ready ─► playing ─► finished
   │            │           │         │
   └────────────┴───────────┴─────────┴─► cancelled | failed (stage)
text-only (no speech worker: shown in the chat, no audio)
```

| State          | Meaning |
| -------------- | ------- |
| `queued`       | Accepted and waiting in the speech lane, behind a chat reply or earlier agent items |
| `synthesising` | The bridge is writing the narration (report fallback) or synthesising its sentences |
| `ready`        | At least one clip has been sent to the renderer; playback is not confirmed yet |
| `playing`      | The renderer confirmed that the first clip started |
| `finished`     | The renderer confirmed that every clip ended or was skipped, with at least one played; `delivery` says whether all of it played |
| `cancelled`    | A chat reply, a new chat or a stop in the page interrupted it; no later clip of it is sent or played |
| `failed`       | It cannot finish; `stage` and `message` say where and what to do |
| `text-only`    | The bridge runs without `--speech`, so the text was shown in the chat only |

States only move forward, and the last four are final. `finished` comes only
from the renderer: the bridge never infers it from a timer or from synthesis
completing. A renderer disconnect is a `failed` result with stage `renderer`,
never success.

Failure stages:

| `stage`     | Cause |
| ----------- | ----- |
| `synthesis` | Synthesis raised an error, no sentence produced a clip, or the item stayed `queued` or `synthesising` for 15 minutes (a chat reply or the speech worker stalled) |
| `playback`  | The renderer could not play any clip (audio failed to load or decode) |
| `renderer`  | The page disconnected first (including a send to it failing), or sent no confirmation within 15 minutes of a clip reaching it |
| `bridge`    | The session already holds 64 unfinished utterances, or 16 sessions are active, so the bridge dropped this one, the oldest |

Messages are fixed text written by the bridge. They never repeat exception
text, the spoken words or anything else from the renderer, so they hold no
secrets or paths. The bridge terminal log names the utterance ID with each clip
ID it sends and with each failure, so a status can be matched to its log lines.

### Delivery

`finished` means that the page reached the end of the utterance, not that every
word was heard. A final `finished` or a `failed` with stage `playback` adds:

| Field              | Meaning |
| ------------------ | ------- |
| `played`           | Clips that played to their end in the page |
| `playback_skipped` | Clips that the page could not load or play |
| `delivery`         | `complete` when every sentence was synthesised and every clip played; `partial` when a sentence failed synthesis (`skipped`) or a clip was skipped in the page; `none` when nothing played; `unknown` when the page sent no counts (an older page) or counts that do not add up to `clips` |

```json
{"state": "finished", "delivery": "complete", "clips": 2, "played": 2, "playback_skipped": 0}
{"state": "finished", "delivery": "partial", "clips": 2, "played": 1, "playback_skipped": 1}
{"state": "failed", "stage": "playback", "delivery": "none", "clips": 2, "played": 0, "playback_skipped": 2}
```

`cancelled` carries no delivery fields. A playback acknowledgement shows that
the page played the audio, not that a person heard it.

### Reading status

`get_utterance_status` with an `id` returns one record:

```json
{"id": "u-3f2a9c1b7d4e5f60", "tool": "say", "state": "playing", "clips": 2, "age_seconds": 1.4}
```

`clips` appears once synthesis has finished. `skipped` counts sentences that
failed to synthesise, and appears only when one did. A `failed` record adds
`stage` and `message`. An ID that this session never received, or that has
expired, returns `{"id": …, "state": "unknown", "message": …}`, never a guess.

The tool **polls**. It sends no MCP notifications, because agent hosts handle
notifications unevenly and polling keeps the protocol to one request and one
reply. To avoid busy loops, pass `wait` (seconds, at most 30). The call then
returns as soon as the utterance reaches a final state, or with the current
state when the time runs out. Most agents never need to poll: the call exists
for when it matters whether the user heard a line.

Without an `id`, the tool returns the diagnostics view:

```json
{"renderer": "connected", "speech": "on",
 "current": {"id": "u-…", "tool": "say", "state": "playing", "age_seconds": 0.8},
 "queue_depth": 1, "recent_failures": []}
```

| Field             | Meaning |
| ----------------- | ------- |
| `renderer`        | `connected` or `disconnected` (no avatar page) |
| `speech`          | `on`, `text-only`, `unavailable` while the speech worker is backing off after repeated crashes, or `unknown` while no page is connected |
| `current`         | This session's utterance that is playing, else synthesising, else ready, else queued; `null` when idle |
| `queue_depth`     | Agent items queued or synthesising in the newest page's speech lane, from every session |
| `recent_failures` | This session's last five failures, oldest first: `id`, `stage`, `message`, `age_seconds` |
| `worker_events`   | The speech workers' last ten crashes, failed starts, restarts and backoffs, oldest first; see [Speech worker crashes](#speech-worker-crashes) |

### Speech worker crashes

The Kokoro and Applio workers are restarted on the next sentence when one
dies (#349). Each crash, failed start and restart is recorded, in memory only:

```json
{"worker": "Kokoro", "event": "crashed", "code": 3, "age_seconds": 4.2,
 "error": "RuntimeError"}
```

| Field      | Meaning |
| ---------- | ------- |
| `worker`   | `Kokoro` or `Applio` |
| `event`    | `crashed` (it exited by itself, or sent a reply the bridge could not read), `start-failed` (it could not be launched, or did not say it was ready in time), `unresponsive` (it stayed running but did not answer a request in time), `restarted` (it is running again), or `backing-off` (see below) |
| `code`     | The exit code, when there is one |
| `error`    | The Python exception type named on the last complete line of that worker's log, such as `FileNotFoundError`, or of the launch error. It is left out when there is none. |

No other log text is kept. Log lines can hold API keys, model paths and user
text that redaction cannot reliably recognise, so the bridge keeps only an
allowlisted exception type and points to the bridge terminal log for details.
A worker that does not say it is ready within 300 seconds (enough for a cold
model load) counts as a failed start. A failed or cancelled start always stops
the half-started process. Cancelling a start is not counted as a failure.

Once running, a worker must answer each request within 120 seconds of the
request being sent or of its last answer to another waiting request, whichever
is later, so sentences queued behind slow ones are not cut short. That grace
is finite: a request waits at most 120 seconds for itself plus 120 seconds for
each request that was already waiting when it was sent, and replies with IDs
the bridge is not waiting for never extend it. A stopped worker's output is
drained while it is reaped, so a full output pipe cannot keep it unreaped. A worker that stays running but
sends nothing usable, such as a reply without a valid ID, is recorded as
`unresponsive` and stopped; the request fails, and the next one starts it
again. A request whose caller cancels it is removed and is not counted, and
its late reply is dropped because each request has its own random ID. When
only Applio fails, a healthy Kokoro worker keeps running and is not restarted.

After 3 crashes, failed starts or unresponsive replies within 60 seconds, the bridge stops
restarting for 60 seconds instead of restart-looping on every sentence. The
request whose failure starts the backoff already reports speech as unavailable.
A failure of the nested Kokoro worker is counted once, under Kokoro. During
that time speech fails fast, diagnostics report `speech: unavailable`, and each
reply posts one chat notice saying that speech is unavailable, so the text
carries on and she never goes quiet without a word. An utterance lost to the
backoff fails with stage `synthesis` and a fixed message; the chat notice names
the worker. While backing off, sentences are not sent for synthesis at all, and
the bridge logs one warning per reply. The first sentence after the backoff
tries to start the worker again.

### Sessions and retention

Each `mcp_server.py` process makes one random session token at start and sends
it with `say`, `report` and `get_utterance_status`. Status is scoped to that
token, so one agent session cannot read another's utterances. Calls without a
token, such as hooks, share a `default` session. The bridge keeps state in
memory only and bounds it:

- 64 records per session: final records are dropped first, oldest first; when
  all 64 are unfinished, the oldest becomes `failed` (stage `bridge`) and is
  dropped;
- 16 sessions, with the least recently used dropped first, its unfinished
  records failing the same way;
- final records kept for 10 minutes;
- records that are not final for 15 minutes become `failed`: stage `synthesis`
  if they were still `queued` or `synthesising`, else `renderer`.

A record that fails or is dropped also leaves the speech lane's list of
utterances awaiting acknowledgement, and wakes any `wait`, so nothing is held
after its record is gone. A `wait` that was running when its record was dropped
returns that final state rather than `unknown`.

### Renderer acknowledgements

The bridge tags each clip of a tracked item with `utterance`. When synthesis
ends, it sends `{"type": "utterance", "id": …, "clips": n}`. The page replies
with `{"type": "playback", "id": …, "state": "playing" | "finished" |
"cancelled" | "failed"}`. It sends `playing` at the first clip. It sends
`finished` once all `n` clips ended or were skipped and at least one played,
and `failed` if none played. Both final frames add `"played": p, "skipped": k`;
the bridge uses them only when they are non-negative integers that add up to
`n`, and otherwise reports `delivery: unknown`. A stop in the page sends
`cancelled` for every open utterance.

A stop can race with synthesis: clips of the stopped utterance may still be in
flight. Both sides drop them. The bridge sends no further clip or `utterance`
frame for a cancelled ID and ends its synthesis, so the lane moves on. The page
keeps the last 64 stopped IDs and refuses their clips before loading them,
while clips of any other utterance play as usual.

The bridge accepts a frame only for an ID that the same page was given, and
only as a forward step, so a stale or forged frame cannot mark another page's
utterance as finished.

## Asking you a question

While an `ask` is open, the chat bar shows `Answer <agent>…` and your next
message (typed, or spoken with **🎤 Talk**) goes back to the agent as the tool
result instead of starting a chat reply. Only one question can be open at a
time. When it times out, the chat bar returns to normal. **New chat** or closing
the renderer ends it with `no answer`.

The reply is plain text for the agent. It never approves the agent host's own
permission prompts: those still appear in the agent host.

MCP hosts may stop waiting for a tool call before the `ask` timeout. If yours
does, pass a smaller `timeout`. In Claude Code, the `MCP_TOOL_TIMEOUT`
environment variable (milliseconds) sets the limit.

## Hooks: speak even when the model forgets

MCP is a pull protocol: she hears only what the agent passes to a tool. To make
her speak even when the model forgets to call `report`, add
`controller/agent_notify.py` as a Claude Code hook, in `~/.claude/settings.json`
or the project's `.claude/settings.json`:

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/home/parrot/Code/avatar-yidhari/.venv/bin/python /home/parrot/Code/avatar-yidhari/controller/agent_notify.py stop --name 'Claude Code'"
          }
        ]
      }
    ],
    "Notification": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/home/parrot/Code/avatar-yidhari/.venv/bin/python /home/parrot/Code/avatar-yidhari/controller/agent_notify.py notification --name 'Claude Code'"
          }
        ]
      }
    ]
  }
}
```

- **`stop`:** sends the agent's final message as a `report` (kind `done`). It
  uses `last_assistant_message` when the host sends it; otherwise it reads the
  trailing assistant text from `transcript_path`. The bridge skips it
  (`skipped`) if the agent already called `report` in the last 2 minutes, so
  she does not say it twice.
- **`notification`:** speaks the host's notice with a `worried` face, for
  example "Claude needs your permission to use Bash". She only tells you;
  you still approve in Claude Code.
- The hook always exits 0, prints nothing and gives up after 5 s, so it never
  blocks the agent, even when the bridge is down.

## Chat and agent share one speech lane

Each renderer connection has one speech lane. With several renderers open, the
agent speaks through the newest one.

- Agent items speak in the order they arrive.
- An agent item waits while a chat reply is running, including its speech.
- A chat message from you (or **New chat**) cancels agent speech: the item
  speaking now and every queued agent item. Their text stays in the chat log.
- In agent-only mode, browser chat is rejected without interrupting agent
  speech; **New chat** still cancels and clears it.
- Without `--speech`, `say` shows the bubble and applies its mood only.

## Replay last speech

Click **↻ Replay last speech** beneath the voice volume controls in **Chat**
once playback is idle. Replay plays the latest spoken turn from the beginning:
one chat reply, or one agent `say`, `report`, or `ask`. Each clip keeps its own
audio, viseme timings, mood and intensity, and uses the current voice volume.
The clips are not stitched into one buffer. Filler and the saved speech-test
sample do not replace the turn.

The button is disabled during playback, loading, queued speech and an active
chat response. Replay uses the existing speech lane; **■ Stop** in **Speech
test** stops replay locally but keeps the turn. A new chat response interrupts
replay. Replay sends no MCP/WebSocket request, does not add chat messages or
invoke TTS, and leaves a pending `ask` unanswered.

One turn is retained per renderer tab, sharing each clip's decoded audio buffer.
The turn is capped at 120 seconds, 32 MiB of decoded float audio across all
channels, and 20,000 viseme cues. Text and transcript are capped at 2,000
characters each. A new turn replaces the previous one only when its first clip
starts; a failed load does not. If a later clip does not fit, the beginning is
kept and the status says the rest was too long. Later clips of that turn are
not appended, so replay does not skip a sentence in the middle. If the first
clip of a new turn does not fit, the previous turn is discarded and a later
fragment does not become the start. Replay does not regenerate expired
audio. **New chat**, a page reload or closing the tab clears this in-memory
turn; the bubble's own **▶ Replay** (below) still works after a reload.
Disconnecting/reconnecting the bridge preserves it, and deleting bridge clip
files does not affect it because no files are fetched during this replay. Each tab's
replay is local to that tab.

The bridge sends a `turn` event when a chat reply or an agent item actually
starts speaking, not when its bubble is queued. Replay uses that boundary, so a
later queued `say` or `report` does not steal the tail of the item still
speaking. A live clip drops any replay clips still waiting, and stops a replay
sentence that is already playing, so an `ask` is not stuck behind the turn.
The sentence already playing from a live reply is left alone.

This widens the latest-clip replay from [#58](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/58).
The turn is tracked in [#97](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/97).

## Replay any spoken bubble

Every chat bubble that Yidhari spoke has a small **▶ Replay** button: a chat
reply, the page-open greeting, and an agent `say`, `report` summary or `ask`.
It plays that bubble's turn from the beginning, clip by clip, with each clip's
own mood, intensity and lip sync, through the same speech lane as
**↻ Replay last speech**. Your own messages, status notices, the thinking
filler, the speech-test sample and anything shown without `--speech` get no
button. The button appears when the turn's first clip arrives, so a bubble
whose speech failed has none.

Like the last-speech replay, the buttons are disabled while a reply is
streaming or any speech is playing, loading or queued. A live clip interrupts a
replay. Replay never calls the LLM or TTS, adds no chat message, and leaves a
pending `ask` waiting for your answer.

### Where the audio lives

The bridge keeps each spoken turn on disk, so replay survives a page refresh
and a bridge restart:

```text
assets/private/speech/turns/<turn id>/      # gitignored
  turn.json                                 # ordered clips: id, mood, weight, text, optional action (#269)
  <clip id>.wav  <clip id>.visemes.json  <clip id>.txt
```

- **One ID per turn.** The bridge picks a 16-hex-character turn ID when a turn
  is created. It travels on the bubble's event (`start` for a chat reply,
  `agent` for `say`/`report`/`ask`), on the `turn` event (with
  `"greeting": true` for the page-open greeting) and on every `speak` event.
  Text-only mode sends no turn ID.
- **The bubble remembers it.** The saved chat log
  ([#105](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/105))
  stores the turn ID with each spoken entry, so a restored bubble finds its
  audio again.
- **Loaded on click.** The renderer fetches `turn.json` and the clips only when
  you press **▶ Replay**, and drops them after playback. Browser memory holds at
  most the turn being played, plus the one turn that **↻ Replay last speech**
  keeps.
- **Checked on both sides.** The renderer builds paths only from a valid turn ID
  and clip ID, and drops a malformed manifest entry. The bridge deletes only
  folders named by a turn ID inside the turns folder, and never follows a
  symlink.
- **No more `speech/live/`.** Clips left there by earlier versions are deleted
  once at bridge start; nothing writes there now.

### Size cap and "Too old to replay"

`--replay-cap-mb` (default **500**, where 1 MB is 1,000,000 bytes) caps the
turns folder. When a new turn opens, and once at bridge start, the bridge
deletes **whole turns, oldest first**, until the folder fits, so no bubble is
left half-playable. The turn being written is never deleted. 500 MB holds about
1 h 45 min of speech (int16 WAV, 40 kHz mono, 80 KB/s). `0` keeps only the
current turn.

When a bubble's turn has been deleted, its button is disabled and reads
**Too old to replay**. A turn folder with no clips reads **No audio to replay**.

**New chat** asks the bridge to delete the audio of every bubble in the chat
log. Once the bubbles are gone, nothing can replay those turns.

> 🛡️ **Privacy.** Recordings of what Yidhari said, and the sentence text in
> `turn.json`, now stay on disk until the cap or **New chat** removes them.
> They are gitignored and served only by the local `serve.py`. Lower
> `--replay-cap-mb` to keep less.

Keeping the chat log after the tab is closed is
[#141](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/141). Its
restored bubbles will reuse these turn IDs. Per-bubble replay is
[#152](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/152).

Validation:

```bash
node --test tests/renderer/*.test.mjs
```

```bash
.venv/bin/python -m unittest tests.test_replay_store
```

For a local end-to-end check with `--agent --speech`: speak a multi-sentence
`say`, wait for playback to finish, then replay. Every sentence should play
again, in order, with its own mood. A newer turn replaces it; a saved sample
should not. Stop a replay and press replay again. Disconnect the bridge and
replay, then reconnect and use **New chat** to clear it. During an `ask`,
verify that replay leaves the question waiting for your answer. For per-bubble
replay: speak two turns, replay the first bubble, refresh the page and replay
it again, then restart the bridge with `--replay-cap-mb 0` and check that the
older bubble reads **Too old to replay** after the next turn.

## Reading her own state

Tracked in [#322](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/322),
part of the senses epic [#321](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/321).
`get_avatar_state` lets the agent check what the avatar is actually showing,
for example "is she visible before I speak?" or "has the calm face settled?".
It is read-only and made for checks on demand, so the agent needs no polling
loop. It covers the avatar's own state only and collects nothing about the
user.

### Turning it on

The self-state sense is **off by default** (#321 rule 4). In the Chat section
of the renderer panel, tick both **Senses** (the master switch for every
sense) and **Share my own state with the agent**. Both choices are saved in
this browser. The sense is on only while both are ticked; do-not-disturb
([#70](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/70)) will
turn it off too once it lands, through the same `sensesEnabled()` check in
[avatar-state.js](../renderer/avatar-state.js).

- While the sense is off the page builds no snapshot and sends none. On every
  connection and every change it tells the bridge with a
  `{"type": "senses", "self_state": true | false}` frame.
- The bridge treats a new connection as off until that frame says on.
- Switching off clears the snapshot the bridge holds and drops any frame still
  waiting in the page. A state frame that reaches the bridge while the sense is
  off is ignored.
- Switching on again starts empty: the tool reads `unknown` until the page
  sends a fresh sample, which it does at once.

This sense observes only the avatar, so it shows no "sense on" indicator; the
indicator in #321 rule 3 is for senses that observe the user.

### What the page sends

While the sense is on, the renderer ([avatar-state.js](../renderer/avatar-state.js))
offers a snapshot every frame and on each visibility change, and sends it to
the bridge as a `{"type": "state", "state": {...}}` frame when it changes.
Sends are debounced to one per 250 ms, at most about 4 a second; the last
change in an interval is sent when the interval ends. A visibility change is
sent at once, since a hidden page's timers are throttled to a second or more.
After a reconnect the page sends its current snapshot again. A test page opened
with `?bridge=off` sends nothing.

The bridge keeps the latest snapshot for each renderer connection, with the
time it arrived, and drops it when that page disconnects or switches the sense
off. The tool reads the newest connection, the same page that speaks agent
calls. Example result:

```json
{
  "renderer_connected": true,
  "sense_enabled": true,
  "mood": "calm",
  "previous_mood": "happy",
  "target_weight": 0.5,
  "observed_weight": 0.01,
  "settled": false,
  "action": null,
  "pose": null,
  "speech": "idle",
  "speaking": false,
  "visible": true,
  "window": "page",
  "utterance_id": null,
  "age_seconds": 0.12
}
```

| Field | Meaning |
| ----- | ------- |
| `renderer_connected` | `true` while a renderer page is connected to the bridge. Set by the bridge, not the page. |
| `sense_enabled` | Whether the user has switched the self-state sense on in that page; `null` with no page. |
| `mood` | The target mood: the one requested last, from the expression catalog. |
| `previous_mood` | The mood still fading out while the blend runs, or `null` once settled. |
| `target_weight` | The weight requested for `mood`, from 0 to 1. |
| `observed_weight` | How strongly `mood` is showing now, 0 to 1, rounded to 0.01: the mean of its morphs' shown values over their preset values. It is an estimate until `settled`: moods that share morphs can make it rise unevenly, and one frame into happy → calm it reads about 0.01 while happy still shows. Neutral reads the resting face's blend, or its requested weight when there is no resting face. |
| `settled` | `true` once every expression morph is at its target and has stopped moving. `set_mood("calm", 0.5)` reads `calm`, `0.5`, `0.5`, `settled: true` once the blend is done. |
| `action` | The built-in action started by a button, speech or the agent, such as `tilt-left`, or `null` for none. A body action is listed before a tentacle action, so one playing alongside a body action is not shown. Ambient idle motions are not listed. |
| `pose` | The held Blender pose playing, or `null`. |
| `speech` | `idle`, `queued` (a clip waits for its turn), `loading` (a clip is decoding or starting) or `playing` (a clip is audible). A clip that fails to decode goes from `loading` to the next clip or to `idle`, never to `playing`. |
| `speaking` | `true` only while `speech` is `playing`. The bridge derives it from `speech`. |
| `visible` | `false` when the window showing her is hidden or minimised. When she is popped out (#52) this is the pop-out window's `document.visibilityState`, otherwise the page's. |
| `window` | Where she is drawn: `page`, `pip` (Document Picture-in-Picture, kept on top) or `popup` (an ordinary pop-up window). |
| `utterance_id` | The [utterance ID](#playback-status-and-utterance-ids) (#57) whose clip is audible now, or `null`. It is `null` unless `speech` is `playing`, so it clears when speech stops, a clip ends with none following, or the page disconnects. The bridge also shows it only for an unfinished utterance that it sent to this page; any other value is `null`. Chat replies and greetings have no utterance ID. |
| `age_seconds` | Seconds since the bridge received this snapshot, rounded to 0.01. The page sends only on change, so an old snapshot can still be current; a large age with `sense_enabled: true` means nothing has changed since. |

**Degrade honestly.** With no renderer connected the tool returns
`renderer_connected: false`, `sense_enabled: null`, every state field as the
string `"unknown"`, and `utterance_id` and `age_seconds` as `null`. A
disconnected page's last snapshot is never returned as if it were current. A
connected page with the sense off, or on but with no snapshot yet, returns the
same unknown fields. A field whose value fails the bridge's checks is also
`"unknown"`, never a guess; `null` for `action`, `pose` or `previous_mood`
means "none", which is different from unknown.

**Untrusted data.** The snapshot comes from the browser, so the bridge keeps
only the fields above and checks each one: moods against the catalog, actions
against the action catalog (a `pose:` reference is not an action), poses
against the pose-name rule, weights as finite numbers clamped to 0–1 (a huge
JSON integer is unknown, not an error), speech phases against their list, and
booleans as booleans. Free text never passes through. The tool description
tells agents the fields are data, not instructions.

**Cost.** The page's own updates use no model tokens; only a
`get_avatar_state` call does. With the sense off, or no bridge connected, the
page skips building snapshots altogether.

### Not in this tool yet

- **Body measurements and gesture outcomes** (head tilt, hand and wrist
  positions, whether a wrist is in frame at a gesture's peak, tentacle motion,
  and whether a gesture finished or was blocked) belong to
  [#333](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/333), along
  with a sectioned view (`expression`, `body`, `speech`, `action`, `window`)
  that a caller can ask for one part of. The flat fields above stay as they
  are.
- **Travel modes** (agent feedback off, on demand, or batched exceptions) are
  [#343](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/343). The
  sense switch here already stops the page sending anything.
- **Utterance IDs and playback status** are
  [#340](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/340).

## Security

- **Owner only.** The socket directory is created with mode 0700 and must be
  owned by you; the bridge refuses a directory that is a symlink, belongs to
  someone else or is open to group or others. The socket is mode 0600, and each
  connection's peer uid is checked with `SO_PEERCRED`.
- **Not the browser socket.** The WebSocket's Origin check stops web pages, not
  local processes, so agent calls never use it.
- **Agent text is untrusted.** Control characters are stripped, lengths are
  capped, moods use the catalog allowlist, and floods get `busy`.
- **Privacy.** With `--tts edge`, spoken text goes to an online service. Use
  `--tts kokoro` to keep agent speech on this machine. With a cloud or proxy
  `--llama-url`, each `report` (with obvious secrets redacted) goes to that
  provider to be summarised, and the bridge prints a notice at startup. Use the
  local llama-server if reports may contain private code.
- **Prompt injection.** A report can try to steer the summariser. It has no
  tools, so the worst case is a misleading sentence or mood; the full report in
  the chat log is the source of truth.
- **No approvals.** Her tools never approve the agent host's permission prompts;
  those stay in the agent host.

## Troubleshooting

- **`bridge not running`:** start the bridge with `--agent`. If the bridge uses
  `--agent-socket`, pass the same path to `mcp_server.py --socket`. The
  default path is `$XDG_RUNTIME_DIR/yidhari/agent.sock`; when a host starts the
  MCP server without `XDG_RUNTIME_DIR` (Claude Desktop does), it uses
  `/run/user/<uid>/yidhari/agent.sock` if that directory exists and is yours,
  and only then `/tmp/yidhari-<uid>/agent.sock`.
- **`no renderer`:** open [the renderer](http://127.0.0.1:8770/renderer/) and wait
  for **Connected · ready**.
- **`Agent socket directory … is not private`:** fix the directory's owner or
  mode (`chmod 700`), or pick another path with `--agent-socket`.
- **Check the tools without an agent:**

  ```bash
  .venv/bin/python - <<'PY'
  import asyncio
  from controller.agent import call_bridge, default_socket_path
  print(asyncio.run(call_bridge(default_socket_path(), {"tool": "say", "text": "Hello from the socket."})))
  PY
  ```
