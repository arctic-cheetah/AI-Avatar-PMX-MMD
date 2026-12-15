# Consolidated Goldfish Audit Synthesis Report

- **Repository:** `/Users/saltycaramel/Documents/Project/AI-Avatar-PMX-MMD`
- **Commit:** `1d4f492` (`master`, pulled from `966d810..1d4f492`, including PR #308 two-arm poses and PR #309 tongue morphs)
- **Date:** `2026-12-16`
- **Drift Re-Check:** `2026-12-16` against `ci/github-actions` (`abea6b6`) via `egm-codebase-details`
- **Personas Run:** `egm-design`, `egm-codebase-details`, `egm-zoom-out`, `egm-comprehension`, `egm-structural`

---

## Drift Re-Check (`2026-12-16` vs `ci/github-actions` `abea6b6`)

A follow-up `egm-codebase-details` pass inspected `ci/github-actions` (`abea6b6`) after adding GitHub Actions CI, Ruff lint, and explicit `actions/cache@v6` pip caching (`#316`):

### Verified Accurate on `ci/github-actions` (`abea6b6`)
- **CI, lint, test & caching docs** (`.github/workflows/ci.yml:20-154`, `pyproject.toml:1-6`, `requirements-dev.txt`, `requirements.txt`, `package.json`, `README.md:395-406`): `python-lint` (`ruff check`, `E9`/`F`), `python-tests` (Python `3.11`/`3.12`, `ffmpeg`, stub `../Applio`, `unittest`), `renderer-tests` (Node `22`, `npm ci --ignore-scripts`, `three@0.170.0`), `repo-hygiene` (JSON parse, `assets/private` guard, conflict markers), `actions/cache@v6` keys, and documented optional skips (`YIDHARI_BLENDER`, `onnx`/`kokoro-v1.0-pertoken.onnx`, `torch`/`numpy`, `/usr/share/dict/words`) all match the implementation.
- **`docs/extra-morphs.md`**: Verified aligned with `renderer/extra-morphs.js`, `renderer/main.js:87, 2740-2754`, `tools/morph-export/`, `assets/morphs/tongue.json`, and tests (aside from the `L140` wording nit noted in §2.9).

### Newly Discovered / Exposed Drift on `ci/github-actions` (`abea6b6`)
- **[High / Blocker] Python `3.10+` claim vs `3.11+` code & CI:** `README.md:142` and `docs/running-the-bridge.md:4` still advertise `Python 3.10+`, whereas `controller/tools.py:249` calls `asyncio.timeout(10)` (Python `3.11+`), `controller/setup_kokoro.py:26, 77-78` uses `hashlib.file_digest` and enforces `3.11 <= version < 3.14` (matching `controller/setup_stt.py:19-20`), `pyproject.toml:2` targets `py311`, `.github/workflows/ci.yml:53-55` tests `3.11`/`3.12`, and `README.md:396` states `(Python 3.11+, ffmpeg)`.
- **[Medium / Major] `README.md` Directory trees omit CI/lint files:** `README.md:33-55` (`## 🗂️ Directory structure`) and `L408-425` (`## 📁 Layout`) omit `.github/` (`.github/workflows/ci.yml`), `pyproject.toml`, `requirements-dev.txt`, `jsconfig.json`, and `assets/poses/`.
- **[Medium / Major] `docs/running-the-bridge.md:230` contradicts `npm ci --ignore-scripts`:** Line `221` runs `npm ci --ignore-scripts`, yet line `230` still claims `tests/renderer/` needs `"no packages needed"` even though `tests/renderer/extra-morphs.test.mjs:8` and `tests/renderer/pose-handover.test.mjs:9` import `three` (`0.170.0`) from `package.json`.
- **[Low / Nit] Minor CI trigger & test-command omissions:** `README.md:402` omits `ci/**` branch pushes and `workflow_dispatch` triggers in `.github/workflows/ci.yml:4-11`, and `docs/testing-kokoro.md:763` lists `node --test tests/renderer/` without `npm ci --ignore-scripts` or `ruff check`.

### Baseline `1d4f492` Drift Status
All baseline `docs/` drift items in §2.1–§2.12 (`docs/architecture-v2.md`, `docs/idle-behaviours.md`, `docs/running-the-bridge.md`, `docs/speech-actions.md`, `docs/pmx-morph-catalog.md`, `docs/shared-expression-catalog.md`, `docs/testing-kokoro.md`, `docs/goo-shaders-on-pmx.md`, and `README.md` UI/CLI omissions) remain unresolved on `abea6b6` and await remediation (tracked in the `EGM` findings below).

---

## Executive Summary & Severity Counts

Five independent Goldfish lenses audited the codebase, runtime architecture, YAGNI/simplicity surface, onboarding experience, and documentation structure at commit `1d4f492`. Across all five reports, the most urgent risks sit in local HTTP/WebSocket trust boundaries (`serve.py`, `bridge.py`, `agent.py`), browser audio autoplay deadlocks (`speech-player.js`), async worker/WASM concurrency and memory leaks (`speech.py`, `applio_worker.py`, `kokoro_worker.py`, `physics-layer.js`), and severe documentation-vs-code drift following rapid feature delivery (notably `docs/architecture-v2.md`, `docs/idle-behaviours.md`, `docs/running-the-bridge.md`, `docs/speech-actions.md`, `docs/pmx-morph-catalog.md`, and onboarding blockers in `README.md`, `docs/setup.md`, and `.env.example`).

**Severity Normalization:** `Critical` covers acute security, data-loss, and runtime-deadlock findings from `egm-design`. `High` covers `egm-design` High findings plus `Blocker`-tier documentation drift, structural defects, out-of-scope prototypes, and onboarding blockers from the remaining four personas. `Medium` maps `Medium`/`Major` findings, and `Low` maps `Low`/`Nit` findings.

| Severity | Deduplicated Count |
| --- | ---: |
| **Critical** | 3 |
| **High** | 18 |
| **Medium** | 20 |
| **Low** | 5 |
| **Total** | **46** |

---

## Top 5 Quick Wins (High Impact, Low Effort)

1. **Unblock Browser Speech Queue on Autoplay Suspension** (`renderer/speech-player.js:140-173`, `renderer/main.js:1788-1803`) — Check `context.state === "running"` / add a timeout to `await context.resume()`, wire a click-to-unlock gesture queue, and reset `speechStarting` in `finally` to prevent permanent speech-queue deadlocks.
2. **Lock Down `renderer/serve.py` Static Root & `Host` Header** (`renderer/serve.py:117-126`) — Replace serving `ROOT` recursively with an explicit allowlist of static roots, validate `Host` against `127.0.0.1:<port>`, and disable raw directory listings to stop DNS rebinding and private file exfiltration.
3. **Unblock Onboarding with `.env.example` & Quick Start Fixes** (`.env.example`, `README.md:60-61, 154-170`) — Populate `.env.example` with `OPENAI_API_KEY` / `BRAVE_SEARCH_API_KEY` and loading instructions, separate text-only `--mode demo` from `setup_kokoro`, and standardize `.venv/bin/python` invocations.
4. **Patch High-Visibility Doc Traps** (`docs/running-the-bridge.md:25, 50`, `docs/goo-shaders-on-pmx.md:8, 26`, `docs/architecture-v2.md:703, 747`, `docs/speech-actions.md:276-277`) — Fix `Start response` → `Start default response`, fix `assets/private/blender/Yidhari_V1.3_PMX.blend` → `assets/Blender/Yidhari_V1.3_PMX.blend`, unwrap accidental H1 `# 18` / `# 19` headings, and correct the false claim about `歯上` (*ha-ue*) / `歯下` (*ha-shita*) morphs.
5. **Remove Trivial Dead Code & Config Mismatches** (`renderer/main.js:2221, 2265`, `controller/bridge.py:46`, `renderer/bridge-client.js:12`, `controller/speech.py:33, 947`, `renderer/main.js:96, 1775`) — Delete the duplicate `get mesh()` accessor, align `MAX_PROMPT` (2000 vs 4000), and drop legacy `LIVE_DIR` / `LIVE_CLIP_DIR` branches.

---

## Findings by Theme

### 1. Architecture, Security & Reliability Risks

#### 1.1 Unauthenticated HTTP Root Exposure & Missing `Host` Validation (`serve.py`) — **Critical**
- **Flagged by:** `[egm-design]` *(with localhost/Origin symptom noted by `[egm-comprehension]`)*
- **Evidence:** `renderer/serve.py:117-126` (`partial(Handler, directory=str(ROOT))`), `controller/stt.py:34-38` (`check_upload`), `controller/pose_store.py:49-53` (`check_pose_upload`). `SimpleHTTPRequestHandler` serves `ROOT` recursively, exposing `.git/`, `.venv*`, `controller/`, `yidhari-mmd/`, and `assets/private/` (speech `.wav` clips, `.txt` transcripts, `.visemes.json`, `stt-worker.log`, `kokoro-worker.log`, `applio-worker.log`). `Origin` is only checked on `POST /stt` and `POST /poses/<name>`, not on `GET`, and `Host` is never validated—allowing DNS rebinding (`evil.com -> 127.0.0.1`) to become same-origin for `GET` requests. `--host 0.0.0.0` exposes the repo to LAN while setting `server.origin = "http://0.0.0.0:<port>"` (breaking `POST` origin checks).
- **Remediation:** Restrict `serve.py` to an explicit allowlist of static roots, validate `Host` against `127.0.0.1:<port>` (or loopback-only), disable directory listings except structured `/poses` JSON, and gate `/assets/private/` reads behind a per-session secret/token.

#### 1.2 Unauthenticated WebSocket Bridge (`bridge.py`, `agent.py`) — **Critical**
- **Flagged by:** `[egm-design]`
- **Evidence:** `controller/bridge.py:37, 822-852, 1003-1111, 1188-1195`; `controller/agent.py:448-488` (`AgentRouter`, `self.stages[-1]` at `480`); `renderer/bridge-client.js:37-40, 404`. `bridge.py` relies solely on `origins=[ORIGIN]` (`http://127.0.0.1:8770`). Any local process spoofing `Origin` over `ws://127.0.0.1:8765` becomes `self.stages[-1]` in `AgentRouter`, silently intercepting MCP `say`/`report`/`ask` payloads; can send `{"type": "reset", "turns": [...]}` (`bridge.py:1101-1104`) deleting up to `MAX_RESET_TURNS` (1000) persisted turn folders via `replay_store.delete_turns`; can send `{"type": "start", "prompt": "..."}` to abuse paid LLM API calls (`OPENAI_API_KEY`) or `--web-search`; and can mutate global `speech_settings.speech_buffering` across all connected clients (`bridge.py:1029-1037`).
- **Remediation:** Issue an ephemeral per-launch session token, use explicit active-client registration/lease instead of implicit `stages[-1]` takeover, scope/authenticate `speech_buffering`/`SynthesisRate` mutations, and enforce the session token on `delete_turns`.

#### 1.3 Renderer `SpeechPlayer` Autoplay Suspension Deadlocks Speech Queue — **Critical**
- **Flagged by:** `[egm-design]`
- **Evidence:** `renderer/speech-player.js:140-173` (`play`, `await context.resume()` at `144`), `renderer/main.js:1760-1851` (`enqueueSpeech`, `playNextSpeech`, `speechIdle`, `speechStarting = true` at `1788`, `await speech.play(clip)` at `1803`). Before a user gesture (e.g., page-open `greet` flow), `context.resume()` has no timeout and does not check `context.state`, remaining pending or leaving `context.state === "suspended"` so `source.onended` never fires. `speechStarting`/`speech.playing` stays `true`, blocking `enqueueSpeech`, `replayTurn`, and `idle` (`!speechIdle()`) until reload or manual `stopSpeech`.
- **Remediation:** Add a timeout on `context.resume()` or check `context.state === "running"` first paired with a click-to-unlock gesture queue; reset `speechStarting` in `finally` tied to `generation`/`liveRun`.

#### 1.4 Concurrent `stdin.write`/`drain` Race and `self.process = None` TOCTOU in `ApplioWorker.request()` — **High**
- **Flagged by:** `[egm-design]`
- **Evidence:** `controller/bridge.py:43, 640-662` (`MAX_IN_FLIGHT = 3`, `speak_segments`); `controller/speech.py:766-878, 919-940` (`ApplioWorker.request`, `cancel`, `close`). Up to 3 concurrent `speak_segments` tasks plus multiple WebSocket connections share `args.speech_worker`. Callers yield at `await self.kokoro.request(...)` (`speech.py:819`), register `self.pending[request_id]`, then write/drain `self.process.stdin` (`873-874`) with no write lock. Worker exit or `close()` while suspended raises `AttributeError` (`self.process is None`) and leaks `future` in `self.pending`; concurrent `drain()` calls on `StreamWriter` are unsafe and can interleave with `cancel()` (`924`).
- **Remediation:** Serialize `stdin` writes/drains and `cancel()` with an `asyncio.Lock`, re-check `self.alive()` under the lock, and clean up `self.pending.pop(request_id, None)` in `finally`.

#### 1.5 Non-Preemptive Worker Cancellation, Missing Timeouts, and Unbounded `cancelled_runs` — **High**
- **Flagged by:** `[egm-design]`
- **Evidence:** `controller/applio_worker.py:181-231, 331-348` (`cancelled_runs: set[str]` at `182`, `rvc_thread` `convert_audio` at `221`, `edge_tts.Communicate(...).save()` at `340`); `controller/kokoro_worker.py:742-775` (`asyncio.Semaphore(1)` at `743`, `cancelled_runs` at `744`, `Synthesizer.synthesize` at `754`); `controller/speech_align.py:52-86` (`ffmpeg`/`rhubarb` at `70, 76`, `rhubarb --version` at `83`); `controller/speech_trim.py:35-50` (`38`). `cancel()` queues JSON over stdin and cannot interrupt network TTS or blocking synthesis. `subprocess.run(..., check=True)` runs without timeouts, `rhubarb --version` spawns on every sentence, and `cancelled_runs` grows unbounded.
- **Remediation:** Add wall-clock timeouts and switch blocking subprocesses to `asyncio.create_subprocess_exec` (kill on cancel), cache `rhubarb --version` once, and bound `cancelled_runs` with a fixed-size LRU/deque.

#### 1.6 Ammo.js (`MMDPhysics`) WASM C++ Memory Leak and 120-Step Main-Thread Freeze — **High**
- **Flagged by:** `[egm-design]`
- **Evidence:** `renderer/main.js:2405, 2431-2452` (`buildPhysics`, `dispose`); `renderer/physics-layer.js:14, 131-141, 180-185` (`PHYSICS_WARMUP_CYCLES = 120`, `rebuild`, `_start`). `dispose()` removes constraints/bodies from the Bullet world without calling `Ammo.destroy(...)`, leaking WASM linear memory on slider/toggle rebuilds. `_start()` synchronously runs `run.warmup(120)` on the main thread, freezing `requestAnimationFrame`.
- **Remediation:** Call `Ammo.destroy(...)` on detached Bullet objects (or mutate existing parameters in-place) and chunk warmup across `requestAnimationFrame` ticks.

#### 1.7 Cross-Platform Peer-UID Bypass, Thread-Unsafe `os.umask`, and Socket Dir TOCTOU — **High**
- **Flagged by:** `[egm-design]`
- **Evidence:** `controller/agent.py:600-635` (`prepare_socket_dir`), `638-647` (`_peer_uid`), `674-679` (`serve`). `_peer_uid()` unconditionally returns `os.getuid()` when `socket.SO_PEERCRED` is absent (macOS/BSD), disabling UID enforcement. `serve()` mutates process-wide `os.umask(0o177)` (`674-678`), risking broken `0o600` directory permissions in concurrent threads. `prepare_socket_dir` has a symlink ancestor TOCTOU window in shared `/tmp`.
- **Remediation:** Implement `getpeereid` / `LOCAL_PEERCRED` fallback for BSD/macOS, remove process-wide `os.umask` mutation, and verify the full directory ancestor chain.

#### 1.8 God-Module Coupling (`bridge.py`, `main.js`) and `ask` Timeout / `TagParser` Races — **High**
- **Flagged by:** `[egm-design, egm-zoom-out]`
- **Evidence:** `controller/bridge.py` (1,647 lines); `controller/mcp_server.py:22`; `controller/tools.py:12`; `controller/agent.py:27, 370-381, 523-568`; `renderer/bridge-client.js:357-369, 495-504`; `renderer/main.js` (2,971 lines, stale header comment `17-18`). Tight bidirectional imports force `mcp_server.py` to pull in all bridge modules just for `load_catalog`. `AgentRouter._ask` starts its timeout before reaching the front of `Stage`, and `bridge.py:1058` drops user `answer` frames arriving right at expiry. In text-only mode (`worker is None`), `Stage._speak` (`agent.py:372-381`) skips `TagParser`, ignoring `[mood]`/`[@action]` tags.
- **Remediation:** Extract cohesive modules from `bridge.py` and `main.js`, defer `Stage._ask` timeout until active at the queue head, and run `TagParser` when `worker is None`.

#### 1.9 Unverified External CDN Dependency (`cdn.jsdelivr.net`) Without SRI or CSP — **Medium**
- **Flagged by:** `[egm-design, egm-comprehension]`
- **Evidence:** `renderer/index.html:255-260`, `renderer/main.js:2400`. External CDN scripts lack SRI/CSP and contradict offline usage expectations in `docs/running-the-bridge.md`.
- **Remediation:** Vendor/bundle local dependencies or add SRI hashes + strict CSP, and document network requirements accurately.

#### 1.10 Per-Frame GC Allocation Pressure & Redundant `updateMatrixWorld` Traversals — **Medium**
- **Flagged by:** `[egm-design]`
- **Evidence:** `renderer/main.js:523-542, 2705, 2764-2822`, `renderer/held-pose.js:502-547, 594-625`, `renderer/idle-motion.js:360-393, 781`, `renderer/goo-frame.js:25-28, 90-94, 127-139`.
- **Remediation:** Pre-allocate scratch math objects outside the 60 fps loop and consolidate `updateMatrixWorld` calls once per frame after all bone layers settle.

#### 1.11 Pop-Out Window Listener and `ResizeObserver` Leaks — **Medium**
- **Flagged by:** `[egm-design]`
- **Evidence:** `renderer/main.js:2911-2933` (`onPopOut()`).
- **Remediation:** Disconnect `ResizeObserver` and remove event listeners on pop-out close/unload.

#### 1.12 Unbounded SSE Parsing, Prompt-Budget Edge Cases, and `MAX_PROMPT` Mismatch — **Medium**
- **Flagged by:** `[egm-design, egm-zoom-out]`
- **Evidence:** `controller/bridge.py:46` (`MAX_PROMPT = 4000`), `257-283` (`Conversation.messages`), `459-462` (`completion_deltas`); `renderer/bridge-client.js:12`, `renderer/index.html:24`, `renderer/voice-input.js:11` (`MAX_PROMPT = 2000`).
- **Remediation:** Bound SSE line/JSON parsing, harden `Conversation.messages` prompt-budget handling, and unify `MAX_PROMPT` from one shared source.

#### 1.13 Speech Queue `setTimeout` Action Timing Drift & Blocking Peer Broadcast — **Medium**
- **Flagged by:** `[egm-design]`
- **Evidence:** `renderer/main.js:1812-1821` (`setTimeout` action timing), `controller/bridge.py:1032-1037` (blocking peer WebSocket broadcast).
- **Remediation:** Schedule speech actions against `AudioContext.currentTime` / playback progress and broadcast peer WebSocket updates concurrently with timeouts.

#### 1.14 Fixed 2-Second WebSocket Reconnect Loop Without Backoff/Jitter — **Low**
- **Flagged by:** `[egm-design]`
- **Evidence:** `renderer/bridge-client.js:403-432`.
- **Remediation:** Add exponential backoff with jitter and a capped max interval.

#### 1.15 Duplicate `get mesh()` Accessor & Mutable Worker Instance Attributes — **Low**
- **Flagged by:** `[egm-design, egm-zoom-out]`
- **Evidence:** `renderer/main.js:2221, 2265` (duplicate `get mesh()`); `controller/kokoro_worker.py:735-739` (`self.plan`); `controller/applio_worker.py:308-312` (`self.current_bends`).
- **Remediation:** Remove the duplicate `get mesh()` getter and pass `plan`/`current_bends` as per-request arguments instead of mutating shared worker state.

---

### 2. Docs-vs-Code Drift & Accuracy

#### 2.1 `docs/architecture-v2.md` Claims Implemented Features Are Missing/Planned & Misstates Defaults — **High**
- **Flagged by:** `[egm-codebase-details, egm-structural]`
- **Evidence:** `docs/architecture-v2.md:25` (`kokoro-onnx 0.6.1, af_heart default`, CPU-only vs `controller/speech.py:128`, `controller/bridge.py:1324`, `controller/kokoro_worker.py:545, 782` defaulting to `af_heart:0.7,af_bella:0.3` and GPU/native support in `kokoro_native.py`); `L205-206` (`hair and coat have no physics yet` vs `L14-15`, `physics-layer.js`, `docs/physics.md`); `L285-286` (claims live queues, cross-segment cancellation, and bridge integration are unimplemented); `L168-169` (hand poses and webcam tracking marked planned/out of scope); `L502` (filler clip `[ ]`); `L509` (claims previous run clips deleted vs `--replay-cap-mb` `turns/<turn>/` in `controller/replay_store.py:3-7`); `L510` (claims Applio reads text from a file vs JSON-line requests in `controller/applio_worker.py:10-14`); `L608, 657` (`0.25 s` trim tail vs `sentence_tail=0.4` in `speech.py:135` + `--punctuation-cadence` `0.6/0.3/0.4` in `bridge.py:1359-1363`); `L901` (`### Planned components` for implemented MCP/agent); `L96, 99` (hardcoded `/home/parrot/Code/Applio{,-rocm}`); omits `--mode agent`, `spoken_text`, `actions.py`/`speech-actions.js`, `extra-morphs.js`, `held-pose.js`, `speech_buffer.py`, `replay_store.py`, `idle-motion.js`, `goo-material.js`, `pop-out.js`, and contradicts itself across `L109, 168, 206, 285, 777-941`.
- **Remediation:** Rewrite `docs/architecture-v2.md` as a concise, accurate current-state architecture guide and move historical milestone notes to a changelog.

#### 2.2 `docs/idle-behaviours.md` Stale Chances, Motion Timings, Tentacle Controls, and Code Index — **High**
- **Flagged by:** `[egm-codebase-details]`
- **Evidence:** `docs/idle-behaviours.md:172-223` omits `hop` and the 3 tongue actions (`tongue-out`, `tongue-peek`, `tehepero` from PR #309), cites stale chances (`13.4%/4.5%/2.2%` vs actual `12.59%/4.20%/2.10%/1.05%` across `SHARED = 20.25` in `renderer/idle-motion.js:525-715`) and wrong `L222-223` proportions (`9.4:9.4:15` vs `4.2:4.2:15`). `L183, 188, 194, 197` disagree with `IDLE_MOTION` in `idle-motion.js:42-125` (`sneeze` 2.3 s & 6° forward & 3° shoulders vs 2.2 s & 5°; `hiccup` 2° chest & 2° headPitch vs 1.5°; `sniffle` 1.6 s vs 1.4 s; `shy-look-away` omits 2° tilt). `L552-556` says `Wave size` is `0 to 2` with 4 tentacle buttons, whereas `renderer/index.html:175-182`, `renderer/tentacle-motion.js:18, 32-34, 89-95`, and `renderer/actions.json:34-38` have `Wave size` `0 to 6`, a `Tail height` slider (`0 to 3`, default `1.7`), and 5 buttons (including `curl`). `## Code` (`L586-607`) omits `hop-rig.js`, `yawn-rig.js`, `shoulder-lift.js`, `hand-drift-rig.js`, `speech-actions.js`, and 6 renderer test files.
- **Remediation:** Sync action probabilities, `IDLE_MOTION` parameters, tentacle slider/button specs, and `## Code` links with `idle-motion.js`, `tentacle-motion.js`, `actions.json`, and `index.html`.

#### 2.3 `docs/speech-actions.md` False Claim About `歯上`/`歯下` (*ha-ue*/*ha-shita*) & Missing `drift` Sidecar — **High**
- **Flagged by:** `[egm-codebase-details]`
- **Evidence:** `docs/speech-actions.md:276-277` claims `歯上` (*ha-ue*) and `歯下` (*ha-shita*) are not morphs on the model and "do nothing", whereas `renderer/held-pose.js:46` (`SJIS_ALIASES`) maps `歯` (*ha*) -> `齿` (*chǐ*), `renderer/facial-layers.js:114` (`SIGNED_MORPHS`) allows negative values for `齿上` (*chǐ shàng*) / `齿下` (*chǐ xià*), `tests/renderer/held-pose.test.mjs:401-411` tests `歯下` (*ha-shita*) `-0.32`, and `gassho.vpd`, `heart-hands.vpd`, and 4 of 5 Set-2 VPDs (`hand-to-ear`, `chotto-wave`, `so-so`, `finger-to-lips`) carry them (suppressed during speech by `quietMouth`; also omitted at `L241-242`). Pose sidecar table (`L164-170`) omits `drift` (#303, `controller/actions.py:164-168`, `renderer/speech-actions.js:187-188`, `renderer/main.js:1973`).
- **Remediation:** Correct `L241-242` and `L276-277` to document `SJIS_ALIASES`, signed teeth morphs, and `quietMouth` suppression, and add `drift` to `L164-170`.

#### 2.4 `docs/running-the-bridge.md` Wrong UI Button Name, Missing `play_action`/`spoken_text`/`--mode agent`, and Flag Drift — **High**
- **Flagged by:** `[egm-codebase-details, egm-structural, egm-comprehension]`
- **Evidence:** `docs/running-the-bridge.md:25, 50` instructs users to `click Start response`, whereas `renderer/index.html:81` labels the button `Start default response`. `L194` omits `play_action` (`controller/mcp_server.py:158-167`), and `L195-196` misstates `report` narration (omitting `spoken_text` and `--report-fallback` in `controller/bridge.py:1234-1238`, creating a contradiction on `report` summarization). `L96` calls Kokoro `experimental CPU Kokoro source`, `L99` ignores `--mode agent` and portrays Edge TTS as sole `--speech` flow, `L138-139` claims other settings live only in `ApplioSettings` despite `--index`/`--applio-dir`/`--rvc-device`/`--rvc-threads` CLI flags, and `L144` omits `--punctuation-cadence` overriding `--sentence-tail`.
- **Remediation:** Fix button text to `Start default response`, document `play_action`, `spoken_text`, `--report-fallback`, `--mode agent`, and CLI overrides, and align Kokoro vs Edge descriptions.

#### 2.5 `docs/pmx-morph-catalog.md` & `docs/shared-expression-catalog.md` Stale Preview Status, Weights, and Panel Count — **High**
- **Flagged by:** `[egm-codebase-details, egm-structural]`
- **Evidence:** `docs/pmx-morph-catalog.md:5` falsely states `These local previews are not yet driven by controller/bridge.py or the LLM.` `L15` (and `docs/shared-expression-catalog.md:74`) list `口左` (*kuchi-hidari*) `1` for `[thinking]` instead of `0.25` (`renderer/expressions.json:32`). `L50-52` mark `い` (*i*), `う` (*u*), `え` (*e*) as `Unmapped` despite `renderer/speech-shapes.json:3-8` and cite retired `[sad-combined]`. `L207` says the panel has 4 sections instead of 9 (`renderer/collapsible-panel.js:2-12`). Stale "not yet" notes also persist in `docs/goo-shaders-on-pmx.md`, `docs/blender-poses.md`, `docs/shared-expression-catalog.md`, and `docs/physics.md`.
- **Remediation:** Remove stale "not yet" notes across catalog/feature docs, correct `[thinking]` `口左` (*kuchi-hidari*) to `0.25`, update vowel mappings and panel count (9), and purge `[sad-combined]`.

#### 2.6 Wrong `.blend` Path in `docs/goo-shaders-on-pmx.md` — **High**
- **Flagged by:** `[egm-structural]`
- **Evidence:** `docs/goo-shaders-on-pmx.md:8, 26` points to `assets/private/blender/Yidhari_V1.3_PMX.blend` instead of existing `assets/Blender/Yidhari_V1.3_PMX.blend` (as used in `docs/goo-bake.md:6, 27` and `docs/pmx-sit-pose.md:11, 144`).
- **Remediation:** Update both occurrences to `assets/Blender/Yidhari_V1.3_PMX.blend`.

#### 2.7 `README.md` Omissions Across Panel Sections, CLI Flags, Layout, Docs Index, and `assets/goo/` Status — **Medium**
- **Flagged by:** `[egm-codebase-details, egm-structural, egm-comprehension]`
- **Evidence:** `README.md:199` lists 7 collapsed panel sections, omitting `Graphics` (`Graphics · グラフィック` (*gurafikku*)) in `renderer/collapsible-panel.js:2-12` and `renderer/index.html:105-106`. `L309-344` omits `agent` from `--mode` (`L311` vs `bridge.py:1232`) and omits `--report-fallback`, `--tools`, `--chat-actions`, `--web-search`, `--search-provider`, `--replay-cap-mb`, `--speech-buffering`, `--speech-max-hold`, `--agent`, `--agent-socket`, plus expressive voice tuning flags (`bridge.py:1234-1538`). `L368-385` omits `--device`, `--backend` (`kokoro_worker.py:787-788`) and `audition_kokoro.py:124-165` flags (`--rvc-threads`, `--plain-voice`, bend/hold/quote flags). `L405-422` names root `avatar-yidhari/` and omits `prototypes/`, `tools/`, `assets/morphs/`, `assets/poses/`, `models/kokoro-native/`, `package.json`, `jsconfig.json`, `requirements-kokoro-rocm.txt`. `L424-447` omits 13–17 docs (`extra-morphs.md`, `speech-actions.md`, `held-poses.md`, `speech-buffering.md`, `llm-tools.md`, `kokoro-native-worker.md`, `voice-volume.md`, `rest-pose.md`, `hand-clearance.md`, `goo-bake.md`, `blender-poses.md`, `easycliproxyapi-yidhari.md`, `restoration-status.md`; 10 of 36 `docs/*.md` completely unlinked). `README.md:49` vs `419` also contradicts whether `assets/goo/` is tracked or `(private repo only)`.
- **Remediation:** Update `README.md` panel sections, CLI flag tables (or reference `--help`), layout tree, `assets/goo/` note, and `## 📚 Docs` index.

#### 2.8 Conflicting Default vs Experimental TTS Documentation (`kokoro` vs `edge`) — **Medium**
- **Flagged by:** `[egm-comprehension, egm-codebase-details, egm-zoom-out]`
- **Evidence:** `README.md:21, 231, 314, 352`, `docs/setup.md:320`, and `docs/running-the-bridge.md:96-106, 140` conflict on whether `kokoro` or `edge` is default vs experimental (code defaults `--tts` to `edge` while `README` promotes Kokoro). Also `docs/setup.md:321, 326` passes `--kokoro-voice af_heart` instead of the default blend `af_heart:0.7,af_bella:0.3`.
- **Remediation:** Align code default (`--tts`) and documentation, and update `docs/setup.md` voice examples to match the default blend.

#### 2.9 `docs/extra-morphs.md` Target-Space Contradiction (PR #309) — **Medium**
- **Flagged by:** `[egm-codebase-details]`
- **Evidence:** `docs/extra-morphs.md:140` labels added `morphAttributes.position` entries `relative`, contradicting `L142-145` and `renderer/extra-morphs.js:103-107` (creates absolute targets when `geometry.morphTargetsRelative` is `false`).
- **Remediation:** Correct `L140` to `absolute` (or clarify the delta-to-absolute conversion).

#### 2.10 `docs/testing-kokoro.md` Self-Contradiction on Expressive Defaults & Stale `live/` Reference — **Medium**
- **Flagged by:** `[egm-structural]`
- **Evidence:** `docs/testing-kokoro.md:69-76` states expressive voice defaults are on by default, contradicting `L128, 166, 234, 278` (off by default); `L66` references removed `live/`.
- **Remediation:** Reconcile expressive voice default claims and remove the `live/` reference.

#### 2.11 `docs/easycliproxyapi-yidhari.md` Version Drift vs `prototypes/yidhari-native-wording/` — **Medium**
- **Flagged by:** `[egm-structural]`
- **Evidence:** `docs/easycliproxyapi-yidhari.md` (`v0.2.0`) has drifted from `prototypes/yidhari-native-wording/` (`v0.3.1`).
- **Remediation:** Archive/remove `prototypes/` (see Finding 3.1) or update/deprecate `docs/easycliproxyapi-yidhari.md`.

#### 2.12 Stale Author-Machine Paths, Checkpoints, and Repair-Era Prose — **Low**
- **Flagged by:** `[egm-codebase-details, egm-zoom-out, egm-comprehension, egm-structural]`
- **Evidence:** Hardcoded `/home/parrot/Code/Applio{,-rocm}` (`docs/architecture-v2.md:96, 99`), `/home/parrot/Code/avatar-yidhari/...` (`docs/pmx-morph-catalog.md:175`), `~/Code/avatar-yidhari` (`docs/setup.md:317`), `/home/lyrebird/...` (`prototypes/yidhari-native-wording/host_smoke.py:16`, `install.md:99`, `persona.md:26`, `docs/easycliproxyapi-yidhari.md:91, 132, 150, 263`), `~/Code/Applio-rocm/README-ROCM.md`, `sample-01.wav`, `AI-Avatar-PMX-MMD` vs `avatar-yidhari`, `HX PRO 370 checkpoint`, and leftover `"recovered Python scaffold"` / `"after repair"` prose.
- **Remediation:** Replace personal paths with repo-relative placeholders and remove repair-era changelog phrasing.

---

### 3. Simplicity, Dead Code & YAGNI

#### 3.1 Dead & Out-of-Scope `prototypes/` (`yidhari-copilot-name/` & `yidhari-native-wording/`) — **High**
- **Flagged by:** `[egm-zoom-out]`
- **Evidence:** `prototypes/yidhari-copilot-name/` (standalone VS Code extension + `mitmproxy` MITM TLS/CA interceptor + local HTTP forwarder) is explicitly marked superseded/unnecessary in its `README.md:6-10` and `docs/easycliproxyapi-yidhari.md:270-286` with zero dependency on `controller/` or `renderer/`. `prototypes/yidhari-native-wording/` (Go/CGO C-ABI shared-library plugin for `CLIProxyAPI`, hardcoding `/home/lyrebird/...`) leaks an unrelated Go toolchain into the PMX avatar repository.
- **Remediation:** Delete `prototypes/yidhari-copilot-name/` and move `prototypes/yidhari-native-wording/` to a separate repository (or archive/remove it).

#### 3.2 Speech Prosody / Micro-Bend Flag Explosion & Dead `hold_vowel`/`_period` Pipeline — **Medium**
- **Flagged by:** `[egm-zoom-out]`
- **Evidence:** `ApplioSettings` (`controller/speech.py:107-278`) has 47 fields plus ~38 lines of manual `math.isfinite` checks (`213-250`), `controller/bridge.py:1323-1594` defines ~25+ micro-tuning CLI flags, `controller/kokoro_worker.py:192-520` implements autocorrelation `hold_vowel`/`_period` + monkey-patched `model._infer` (`377-404`), `controller/applio_worker.py:130-166` monkey-patches `Pipeline.get_f0`, and `setup_kokoro.py:41-61` writes a second ~325 MB `kokoro-v1.0-pertoken.onnx`. `drawl_hold` (`0.0`, `"off: short vowels break up when held"`) and `interjection_hold` (`0.0`) are dead/superseded by `drawl_stretch` (`0.125`), yet `hold_vowel()`/`_period()` remain wired across 4 layers.
- **Remediation:** Remove dead `drawl_hold`/`interjection_hold` fields and `hold_vowel()`/`_period()` plumbing across all 4 layers, and consolidate unused micro-bend flags.

#### 3.3 ONNX `InferenceSession` Duck-Type Shim (`NativeSession`) — **Medium**
- **Flagged by:** `[egm-zoom-out]`
- **Evidence:** `controller/kokoro_native.py:50-125` (`NativeSession`), `kokoro_runtime.py`, `setup_kokoro_rocm.py` mimic `onnxruntime.InferenceSession` to pass PyTorch `KModel` into `kokoro_onnx.Kokoro.from_session`, coupling to private `_infer`/`_tokens_input`/`_input_dtypes`.
- **Remediation:** Wrap PyTorch `KModel` behind a clean synthesizer interface instead of duck-typing `onnxruntime.InferenceSession` internals.

#### 3.4 Proliferating Procedural Bone-Layer Modules & Embedded Web Scrapers (`tools.py`) — **Medium**
- **Flagged by:** `[egm-zoom-out]`
- **Evidence:** 8+ procedural bone-layer modules (`thinking-pose.js`, `thinking-rig.js`, `yawn-rig.js`, `rest-pose.js`, `hand-drift-rig.js`, `shoulder-lift.js`, `hop-rig.js`, `follow-through.js`, `pose-drift.js`, `tentacle-motion.js`) write overlapping bones; `controller/tools.py` (335 lines) embeds Bing XML RSS, DuckDuckGo HTML scraping, and Brave JSON API.
- **Remediation:** Consolidate overlapping bone-layer rigs into a unified pose/blend scheduler and trim `tools.py` to a single configured search provider or thin adapter.

#### 3.5 Duplicated Logic Across Pose Validation, CLI Flags, Worker IPC, `localStorage`, and Legacy `LIVE_DIR` — **Medium**
- **Flagged by:** `[egm-zoom-out, egm-design]`
- **Evidence:**
  - Pose sidecar validation: `controller/actions.py:91-168` (`_pose_motion`, `pose_settings`) duplicates `renderer/speech-actions.js:121-190` via `tests/pose-motion-cases.json` & `tests/pose-drift-cases.json`, even though `mcp_server.py:81-85, 94` only reads `name`, `label`, `description`, `speech`.
  - CLI flags: duplicated between `bridge.py:1323-1594` and `audition_kokoro.py:27-53, 115-167` (whereas `tools/report_latency.py:133` reuses `bridge.build_parser()`).
  - Worker IPC: `ApplioWorker.__init__` (`speech.py:644-667`) spawns a nested `ApplioWorker` as `self.kokoro`; `SttWorker` (`stt.py:53-155`) re-implements JSON-line IPC synchronously; `applio_worker.py:234-262`, `kokoro_worker.py:742-775`, and `stt_worker.py:98-135` each write separate stdin loops.
  - `localStorage`: `speech-actions.js:199-215` and `greeting.js:49-87` duplicate `stored-toggle.js` (`bindStoredToggle`); `main.js` has 6 raw `localStorage` `try/catch` blocks.
  - Legacy `LIVE_DIR`: `bridge.py:1137` deletes it at startup, yet `speech.py:33, 947` and `main.js:96, 1775` keep `LIVE_CLIP_DIR` branches.
- **Remediation:** Reuse `bridge.build_parser()` in `audition_kokoro.py`, share a JSON-line worker IPC helper, standardize on `stored-toggle.js`, remove dead `LIVE_DIR`/`LIVE_CLIP_DIR` branches, and drop redundant Python pose-motion validation.

---

### 4. Onboarding & Comprehension Gaps

#### 4.1 No Acquisition Path or Fallback for Mandatory Private Assets (`.pmx` & RVC Models) — **High**
- **Flagged by:** `[egm-comprehension]`
- **Evidence:** `README.md:52, 144, 152-172, 238, 421, 486`; `docs/setup.md:27, 37-43`. Mandatory `.pmx` and RVC voice files (`Yidhari-zzz_75e_21450s.pth` / `.index`) have no acquisition instructions or fallback/substitute path.
- **Remediation:** Document how to supply a custom/sample PMX model and provide an explicit Kokoro-only (non-RVC) Quick Start path.

#### 4.2 `README.md` Links `docs/setup.md` as Complete Setup Guide, but Core Prerequisites Are Missing — **High**
- **Flagged by:** `[egm-comprehension]`
- **Evidence:** `README.md:60-61` links `docs/setup.md` as "the avatar setup guide", yet `docs/setup.md` covers only Applio ROCm/CUDA GPU setup and skips `.venv`, `setup_kokoro`, `rhubarb`, and `llama-server`.
- **Remediation:** Add `.venv`, `setup_kokoro`, `rhubarb`, and `llama-server` steps to `docs/setup.md` (or split GPU RVC setup into its own optional guide).

#### 4.3 Empty `.env.example` Without Key Names or Loading Instructions — **High**
- **Flagged by:** `[egm-comprehension]`
- **Evidence:** `.env.example` (line 1) is only a comment, omitting `OPENAI_API_KEY` and `BRAVE_SEARCH_API_KEY` and failing to specify auto-load vs `source .env` (`README.md:204, 339, 393`).
- **Remediation:** Add commented placeholders (`OPENAI_API_KEY=`, `BRAVE_SEARCH_API_KEY=`) to `.env.example` and clarify loading behavior in `README.md`.

#### 4.4 Quick Start Forces `setup_kokoro` for Text-Only Demo & Mixes Python Paths — **Medium**
- **Flagged by:** `[egm-comprehension]`
- **Evidence:** `README.md:154-170` forces `setup_kokoro` before `--mode demo`; `README.md:158-178, 214, 234, 270` and `docs/running-the-bridge.md:124, 185` mix bare `python3`/`python` with `.venv/bin/python`.
- **Remediation:** Separate minimal text-only `--mode demo` from speech setup and standardize all commands on `.venv/bin/python`.

#### 4.5 Hardcoded Linux/Ubuntu/AMD Assumptions & Python Version Ambiguity — **Medium**
- **Flagged by:** `[egm-comprehension]`
- **Evidence:** `Python 3.10+` (`README.md:142`, `docs/running-the-bridge.md:4`) vs `Python 3.12` + `Ubuntu 22.04` (`docs/setup.md:23-24`, `README.md:267`); Debian `apt` commands; `$XDG_RUNTIME_DIR` without fallback guidance.
- **Remediation:** Reconcile Python version requirements and document OS support and `$XDG_RUNTIME_DIR` fallbacks.

#### 4.6 Undefined Jargon, Broken `README.md` Mermaid Diagram, and `llama-server` Onboarding Gap — **Medium**
- **Flagged by:** `[egm-comprehension]`
- **Evidence:** Undefined acronyms/terms (`PMX`, `MMD`, `MCP`, `Kokoro`, `Applio`, `RVC`, `Rhubarb`, `EasyCLIProxyAPI`, `VSIX`, `Baked Goo shader`, `CustomSTFT`, `ONNX`, `F0`, `gfx1151`, `UMA APUs`, `SSE`, `espeak`). `README.md:84-112` Mermaid diagram omits `mcp_server.py`/`agent.sock` and the `serve.py :8770` HTTP hop for speech clips while leaking `swayAnglesAt`. `docs/running-the-bridge.md` omits `llama-server` install/launch steps, introduces `--mode agent` before LLM mode, and does not explain `127.0.0.1` vs `localhost` Origin rejection.
- **Remediation:** Add a concise glossary, fix the Mermaid diagram (`mcp_server.py`, `agent.sock`, `serve.py :8770`), document `llama-server` setup, and order modes from demo -> LLM -> agent.

#### 4.7 `AGENTS.md` & `YIDHARI-AVATAR-INSTRUCTIONS.md` Mix Personal Persona with Contributor Docs — **Medium**
- **Flagged by:** `[egm-comprehension]`
- **Evidence:** Both files mix personal assistant persona instructions ("Purple Team Operations Assistant", "waifu-like personality", personal dates, "this PC" / "the laptop's `~/.codex/AGENTS.md`") with engineering contributor rules; `AGENTS.md:119` uses `まばたき` (*mabataki*) without romaji (violating `L27-29`), and cites `"the scratchpad"`, `browser_run_code_unsafe`, and unlinked `docs/issue-labels.md`.
- **Remediation:** Separate personal assistant persona configuration from contributor/testing instructions, add romaji beside `まばたき` (*mabataki*), and link `docs/issue-labels.md`.

#### 4.8 Minor `README.md` Nits (`npm ci --ignore-scripts`, `--context-tokens`) — **Low**
- **Flagged by:** `[egm-comprehension]`
- **Evidence:** Unexplained `npm ci --ignore-scripts` vs `npm install`, and `--context-tokens N (at least 65536)`.
- **Remediation:** Add brief one-line explanations for both flags.

---

### 5. Documentation Structure & Redundancy

#### 5.1 Orphaned `docs/research/` Directory, Root Doc Orphans, and Missing `docs/README.md` — **High**
- **Flagged by:** `[egm-structural, egm-codebase-details]`
- **Evidence:** `docs/research/` is advertised in `README.md:42` with no `docs/research/README.md` or `index.md` and zero inbound links, while spike/research docs sit loose in `docs/`. `docs/kokoro-gpu-spike.md` is a complete root orphan; 10 of 36 `docs/*.md` files have no links in `README.md` (17 missing from `## 📚 Docs`), and no `docs/README.md` exists.
- **Remediation:** Add `docs/README.md` and `docs/research/README.md`, move spike/research notes into `docs/research/`, and index all active docs.

#### 5.2 Accidental H1 Headings & Heading Hierarchy Defects — **High**
- **Flagged by:** `[egm-structural]`
- **Evidence:** `docs/architecture-v2.md:703, 747` has accidental H1 headings (`# 18 ...`, `# 19 ...`) from line-wrapping `#18`/`#19` at column 1; `docs/rest-pose.md:23` skips H1->H3; `docs/testing-kokoro.md` uses flat H2 numbering (`2a.`-`2i.`).
- **Remediation:** Unwrap `#18`/`#19` in `docs/architecture-v2.md` and normalize heading levels in `rest-pose.md` and `testing-kokoro.md`.

#### 5.3 Obsolete `architecture.md` / `restoration-status.md` & Bloated, Split Feature Docs — **High**
- **Flagged by:** `[egm-structural, egm-zoom-out]`
- **Evidence:** Obsolete `docs/architecture.md` (VRM/Live2D/Piper sketch) and `docs/restoration-status.md` remain alongside 951-line `docs/architecture-v2.md`. >7,300 lines of docs mix PR validation/session-diary logs into `agent-voice.md`, `voice-volume.md`, and `gaze-tracking.md`, while Kokoro GPU docs are split across 3 overlapping files (`kokoro-gpu-spike.md`, `kokoro-native-worker.md`, `testing-kokoro.md`).
- **Remediation:** Remove or archive `docs/architecture.md` and `docs/restoration-status.md`, consolidate the 3 Kokoro GPU docs into one canonical document, and strip PR diary logs from reference docs.

#### 5.4 `README.md` Structural Duplication & Misplaced Sections — **Medium**
- **Flagged by:** `[egm-structural, egm-codebase-details, egm-comprehension]`
- **Evidence:** `README.md` duplicates repository layout (`L31-65` vs `L405-422`), duplicates Bridge flags (`L309-344` vs `L348-366`) with an empty `### 🚩 CLI flags added / expanded` wrapper (`L346`), and puts LLM companion tools (`L389-393`) under `## 🧪 Tests`.
- **Remediation:** Deduplicate layout and Bridge flag sections, delete the empty `### 🚩 CLI flags added / expanded` wrapper, and move LLM tools out of `## 🧪 Tests`.

#### 5.5 Fragile Emoji Heading Anchors — **Medium**
- **Flagged by:** `[egm-structural]`
- **Evidence:** Emoji heading anchors in `docs/setup.md:9, 11, 158, 312` and `docs/running-the-bridge.md:125`.
- **Remediation:** Remove emojis from link-targeted headings or add explicit HTML anchors.

#### 5.6 Typos & Unlinked Plain-Text Doc References — **Low**
- **Flagged by:** `[egm-codebase-details, egm-structural, egm-comprehension]`
- **Evidence:** `docs/speech-actions.md:313-314` sentence break typo; `docs/goo-shader.md:210` `[[Process Diffuse]]` double-bracket typo; plain-text doc references throughout `docs/`.
- **Remediation:** Fix both typos and convert plain-text file references into relative Markdown links.

---

## Recommended Remediation Roadmap

### Immediate (Security, Deadlocks & Onboarding Blockers)
1. **Harden local network boundaries:** Lock `renderer/serve.py` to an explicit static allowlist, enforce `Host` validation, and protect `/assets/private/`; add ephemeral per-launch token auth and explicit client registration/lease to `controller/bridge.py` / `AgentRouter` (plus `getpeereid`/`LOCAL_PEERCRED` and removal of `os.umask` in `controller/agent.py`).
2. **Fix speech/worker concurrency & deadlocks:** Add `context.resume()` timeout/gesture unlock + `finally` guard in `renderer/speech-player.js` / `renderer/main.js`; serialize `ApplioWorker` `stdin`/`cancel` with an `asyncio.Lock` and `pending` cleanup in `controller/speech.py`; add subprocess timeouts, `asyncio.create_subprocess_exec`, cached `rhubarb --version`, and bounded `cancelled_runs` sets.
3. **Fix WASM memory leak & main-thread freeze:** `Ammo.destroy(...)` on physics disposal and chunk `warmup(120)` across `requestAnimationFrame` ticks.
4. **Unblock new contributors:** Populate `.env.example`, fix `docs/setup.md` / `README.md` Quick Start (`.venv`, `setup_kokoro`, `rhubarb`, `llama-server`, private asset fallback), and fix high-visibility doc traps (`Start default response`, `.blend` path, `architecture-v2.md` H1 wraps, `歯上`/`歯下` (*ha-ue*/*ha-shita*) morph note).

### Short-Term (Docs Accuracy, Modularization & Robustness)
1. **Reconcile core documentation with code:** Rewrite `docs/architecture-v2.md` (retiring `docs/architecture.md` and `docs/restoration-status.md`), update `docs/idle-behaviours.md`, `docs/running-the-bridge.md`, `docs/pmx-morph-catalog.md`, `docs/shared-expression-catalog.md`, `docs/extra-morphs.md`, `docs/testing-kokoro.md`, and `README.md` (including Mermaid diagram, single layout/CLI flag section, and `docs/README.md` / `docs/research/README.md` indexes).
2. **Decompose God modules & fix edge-case bugs:** Split `controller/bridge.py` and `renderer/main.js`, fix `Stage._ask` queue-head timeout and text-only `TagParser` invocation, add SRI/CSP or local bundling for `cdn.jsdelivr.net`, pre-allocate 60 fps scratch math objects, clean up `onPopOut()` observers/listeners, unify `MAX_PROMPT`, bound SSE parsing, and sync speech actions to `AudioContext.currentTime`.
3. **Prune dead/out-of-scope code:** Remove `prototypes/yidhari-copilot-name/`, relocate/archive `prototypes/yidhari-native-wording/`, remove dead `hold_vowel`/`_period` & `LIVE_DIR` branches, and deduplicate CLI flags (`audition_kokoro.py`), `localStorage` (`stored-toggle.js`), and worker IPC.

### Cleanup (Polish & Long-Term Maintainability)
1. **Rationalize subsystems:** Replace `NativeSession` duck-typing with a narrow KModel synthesizer wrapper, consolidate overlapping procedural bone-layer JS modules, and simplify `controller/tools.py` search providers.
2. **Hygiene & consistency:** Consolidate the 3 Kokoro GPU docs, strip PR diary logs from feature docs, standardize Python version/OS notes, separate personal persona rules from contributor instructions in `AGENTS.md`, replace hardcoded `/home/parrot`/`/home/lyrebird` paths, add WebSocket reconnect backoff/jitter, and fix remaining Markdown formatting/link nits.
