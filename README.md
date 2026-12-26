# 🌸 avatar-yidhari

A local virtual avatar for **Yidhari**: a PMX model in the browser that talks with a local LLM, shows moods on her face, and speaks in her own voice with lip sync. Built for Ubuntu 24.04 on an AMD Ryzen AI MAX+ 395 (Strix Halo).

![Yidhari in the renderer: winking with a V-sign (a Blender pose) beside the chat panel](docs/images/yidhari-demo.webp)

*Yidhari demo: the renderer in VS Code's browser, holding the `wink-v-sign` pose authored in Blender, with the chat panel showing agent reports.*

## ✨ What she can do

- 💬 **Chat:** type into the chat bar; replies stream from a local `llama-server`.
- 🤖 **Agent voice:** start with `--mode agent` for MCP voice/presentation without a chat or summarisation LLM, or add `--agent` to companion chat. Hosts such as Claude Code, Claude Desktop or Codex can speak (`say`), display full reports with host-authored `spoken_text` narration (`report`), ask questions (`ask`) and change expressions (`set_mood`). Legacy report summarisation remains optional — see [docs/agent-voice.md](docs/agent-voice.md).
- 🕰️ **Time-of-day greeting:** whenever you open the page she greets you for your local time of day (morning, afternoon, evening or late night) with a matching mood, from a small fixed phrase list — no LLM, nothing leaves the machine. With speech on, the bridge says it aloud (once per connection, outside the chat history); a text-only bridge shows the bubble and mood only. Browsers may hold the audio until your first click on the page. Switch it off with the **Time-of-day greeting** tick box in the Chat panel.
- 😆 **Idle tap reactions** — With speech and **Gestures while speaking** enabled, tap the model for a short spoken reaction. Drag to orbit as usual. [Precompile the nine lines](docs/pokes.md#precompile-before-the-first-tap) to avoid first-use synthesis.
- ↻ **Replay last speech:** the Chat panel replays the latest spoken turn from the beginning, with each clip's mood and lip sync. Keeps one bounded turn in memory, without regenerating speech or changing the conversation — see [replay policy](docs/agent-voice.md#replay-last-speech).
- ▶ **Replay any bubble:** every spoken chat bubble has its own replay button, even after a page refresh or bridge restart. Turns are kept on disk under a 500 MB cap (`--replay-cap-mb`), oldest first; deleted ones read *Too old to replay* — see [per-bubble replay](docs/agent-voice.md#replay-any-spoken-bubble).
- 💾 **Chat log kept on close:** the on-screen chat comes back after a refresh or after closing the browser (`localStorage`, display only; her memory starts fresh). **New chat** clears it — see [chat log after a refresh or close](docs/conversation-history.md#chat-log-after-a-refresh-or-close).
- 🎤 **Voice input:** click **🎤 Talk**, speak, click **■ Stop**. Local Whisper on the CPU turns it into a chat prompt; audio never leaves the machine ([docs/voice-input.md](docs/voice-input.md)).
- 😊 **Moods:** the LLM adds tags such as `[soft-smile:0.6]`, which become facial expressions from a catalog of 50 presets.
- 🤔 **Thinking face:** while the model reasons, she looks thoughtful, with an eyes-up gesture and a thought bubble.
- 💭 **Optional spoken filler:** `--thinking-filler` prepares one “Hmm…” clip at startup and plays it once before the real answer.
- 🎙️ **Voice:** each sentence is synthesised locally with Kokoro TTS (`--tts kokoro`), then converted to Yidhari's voice with an Applio RVC model. Edge TTS is still available with `--tts edge`.
- ⏳ **Speech buffering:** on slower CPUs she can wait until her reply is ready (or until enough of it is ready) before speaking, so she does not pause between sentences. Choose *Stream*, *Wait for full reply* or *Adaptive* in the Chat panel, or start with `--speech-buffering` — see [docs/speech-buffering.md](docs/speech-buffering.md).
- 👄 **Lip sync:** Rhubarb Lip Sync times mouth shapes from the final audio, and the renderer plays them on the audio clock.
- 👀 **Idle life and tuning:** automatic blinking, plus wink controls and a morph test bench for tuning expressions.
- 🌊 **Slow sway:** her upper body drifts on gentle sine waves with a breathing motion, and settles back to still when toggled off — see [docs/body-sway.md](docs/body-sway.md).
- 🧘 **Relaxed arms:** her arms rest with softly bent elbows and gently curled fingers, hands hanging in line with her legs, instead of hanging straight from the T-pose — see [docs/rest-pose.md](docs/rest-pose.md).
- 😴 **Idle behaviours:** when no chat or bridge message comes for a minute she idles with small actions (glances, head tilts, shrugs, sighs, a stretch and yawn, a dozing nod), and after ten she stretches and turns sleepy with slower blinks, still doing one every two minutes. Each action can be ticked on or off in the panel. The next chat, voice input or agent message wakes her with a brief surprised → happy; the mouse does not. Timings and an off switch are in the panel — see [docs/idle-behaviours.md](docs/idle-behaviours.md).
- 👁️ **Gaze tracking:** her eyes (and gently, her head) follow your mouse cursor and/or your face on webcam — see [docs/gaze-tracking.md](docs/gaze-tracking.md). The webcam only starts when you toggle it on, and frames never leave the browser.
- 📌 **Pop-out window:** click **📌 Pop out** to float her portrait in an always-on-top picture-in-picture window while you work in other apps (Chrome/Edge 116+; Firefox and VS Code's browser get a popup window; on Ubuntu Wayland pin either with **Super+T**). **💬** adds the chat and settings panel beside her; speech, moods and agent voice keep working — see [docs/pop-out-window.md](docs/pop-out-window.md).

## 🗂️ Directory structure

```text
AI-Avatar-PMX-MMD/
├── .github/                    # ⚙️ GitHub Actions CI workflows
├── controller/                 # 🐍 Python bridge, MCP/agent interface and speech pipeline
│   ├── bridge.py               # 💬 Chat/agent orchestration and renderer WebSocket bridge
│   └── mcp_server.py           # 🔌 Avatar tools exposed to coding agents
├── renderer/                   # 🖥️ Browser avatar, expressions, animation and chat UI
│   ├── index.html              # 🏠 Browser entry page
│   └── serve.py                # 🌐 Local web server and optional speech-to-text endpoint
├── docs/                       # 📚 Setup guides, architecture and feature documentation
│   └── research/               # 🔬 Research chronology, decisions and validation records
├── prototypes/                 # 🧪 Standalone experiments outside the avatar application
│   ├── yidhari-native-wording/  # 🌸 Native EasyCLIProxyAPI persona/name/style plugin
│   └── yidhari-copilot-name/    # 🧩 Earlier experimental VS Code extension and proxy
├── tests/                      # ✅ Python checks and renderer JavaScript tests
├── tools/                      # 🛠️ Latency reports, model probes and morph comparison grids
├── models/                     # 🧠 Local speech/model files (gitignored)
├── assets/goo/                 # 🎨 Baked Goo shader textures and inputs (docs/goo-bake.md)
├── assets/morphs/              # 😋 Extra vertex morphs added at load time (docs/extra-morphs.md)
├── assets/poses/               # 🧍 Authored VPD poses and speech-action settings
├── assets/private/             # 🔒 Private clips, comparison grids and other local artifacts
├── yidhari-mmd/                # 👩 Private PMX model pack (gitignored)
├── pyproject.toml              # 🧹 Ruff lint configuration
├── requirements*.txt           # 📦 Python dependencies (runtime, dev lint, Kokoro, STT)
├── jsconfig.json               # 🧭 JavaScript editor module resolution
└── package.json                # 📦 JavaScript editor and test dependencies
```

The avatar runtime lives in `controller/` and `renderer/`; prototypes have their
own build, test and installation instructions. Start with the
[native plugin installation guide](prototypes/yidhari-native-wording/install.md)
for persona persistence through EasyCLIProxyAPI, or the
[avatar setup guide](docs/setup.md) for the avatar itself.

Local model packs, `assets/private/`, generated plugin binaries/VSIX packages
and Python virtual environments are not distributed with the tracked source.
Follow the relevant setup guide to supply or generate them on another machine.

## 🔬 Prototypes beyond the avatar

The [prototypes folder](prototypes/) holds standalone experiments for features
outside the avatar application.

The [Yidhari Copilot Name prototype](prototypes/yidhari-copilot-name/README.md)
is an experimental VS Code extension that replaces recognised Copilot identity
instructions with `yidhari` and changes “short and impersonal” to “friendly and
concise.” It preserves user/tool messages and other instructions, offers
reversible proxy routing and replacement diagnostics, and can be packaged locally
as a VSIX. It runs independently of the avatar.

For models routed through EasyCLIProxyAPI, the preferred approach is the
[native wording plugin](docs/easycliproxyapi-yidhari.md), which applies the edits
inside the existing core without an additional proxy or certificate setup.
The extension's proxy modes remain experimental alternatives.

## 🧭 How it works

```mermaid
flowchart TD
    U([🧑 You]) -->|chat bar or 🎤 mic| R
    subgraph Browser["🖥️ Browser renderer · 127.0.0.1:8770"]
        R[Chat + controls] --> E[Expression controller]
        P[Speech player] --> M[PMX morphs]
        E --> M
        SW[🌊 swayAnglesAt · 6/9/4 s] -.->|rest × small delta| M
    end
    R <-->|WebSocket :8765| B
    R -.->|"POST /stt (audio)"| V[serve.py --stt<br/>local Whisper, CPU]
    V -.->|transcript only| R
    subgraph Bridge["🐍 controller/bridge.py"]
        B[Tag parser] --> S[Sentence splitter]
    end
    B <-->|"/v1/chat/completions"| L[(🤖 llama-server :8080)]
    S --> W
    subgraph Speech["🎙️ --speech"]
        W[Kokoro worker<br/>local TTS] --> C[Applio worker<br/>RVC]
        C --> T[Trim padding<br/>and breaths]
        T --> A[Rhubarb<br/>lip-sync timing]
    end
    A -->|clip ID| R
    A -.->|WAV + mouth shapes| P
```

The LLM only supplies text and mood tags. Mouth timing is measured from the final audio, never invented by the LLM. Only a generated clip ID crosses the WebSocket; the browser loads the files from the local server.

### 🗣️ One spoken reply

```mermaid
sequenceDiagram
    participant You
    participant Renderer
    participant Bridge
    participant LLM as llama-server
    participant Worker as Applio worker
    You->>Renderer: type a message
    Renderer->>Bridge: {"type":"start","prompt":"…"}
    Bridge->>LLM: stream chat completion
    LLM-->>Bridge: reasoning tokens
    Bridge-->>Renderer: thinking mood 🤔
    LLM-->>Bridge: "[happy] Hello there. How are you?"
    Bridge->>Worker: sentence 1, then sentence 2 (pipelined)
    Worker-->>Bridge: converted WAV
    Bridge->>Bridge: trim + align
    Bridge-->>Renderer: speak {id, mood, text}
    Renderer->>Renderer: set mood, play audio + lip sync
    Bridge-->>Renderer: end
    Renderer->>Renderer: ease back to neutral 😌
```

## 🧰 Requirements

| Needed for         | What                                                                                                                   | Notes                                                                                                                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Everything         | Python 3.11+                                                                                                           | Bridge and renderer server                                                                                                                                                                          |
| Everything         | Chrome or another modern browser                                                                                       | Loads Three.js from a CDN                                                                                                                                                                           |
| Everything         | `yidhari-mmd/伊德海莉.pmx`                                                                                           | Local model pack, gitignored; its readme forbids redistribution                                                                                                                                     |
| Chat               | `llama-server` (llama.cpp) on `127.0.0.1:8080`                                                                     | Any OpenAI-compatible server should work                                                                                                                                                            |
| 🎙️ Voice         | Kokoro local TTS                                                                                                       | Installed by `python3 -m controller.setup_kokoro`; runs in `.venv-kokoro` and stores models under `models/kokoro/`                                                                            |
| 🎙️ Voice         | [Applio](https://github.com/IAHispano/Applio) 3.6.6 at `../Applio` with its own `.venv` and the Yidhari voice model | Kept separate from this repo's environment. Use `../Applio-rocm` with `--applio-dir` for ROCm GPU RVC — full GPU setup for AMD ROCm **and** NVIDIA CUDA in [docs/setup.md](docs/setup.md) |
| 🎙️ Voice         | [Rhubarb Lip Sync](https://github.com/DanielSWolf/rhubarb-lip-sync/releases) 1.14.0 and `ffmpeg` on `PATH`          | Rhubarb aligns mouth shapes; ffmpeg decodes audio                                                                                                                                                   |
| 🎤 Voice input     | faster-whisper in `.venv-stt` and a microphone                                                                       | Installed by `python3 -m controller.setup_stt`; models in `models/whisper/`; enabled with `renderer/serve.py --stt`                                                                           |
| 🎙️ Edge fallback | Internet access                                                                                                        | Only needed for `--tts edge`; Edge TTS is online and receives the spoken text                                                                                                                     |

## 🚀 Quick start

1. **Set up the Python environment and Kokoro** (once). The Kokoro setup downloads its local model and voice assets, then speech can run without sending text to an online TTS service:

   ```bash
   python3 -m venv .venv
   .venv/bin/python -m pip install -r requirements.txt
   python3 -m controller.setup_kokoro
   ```
2. **Start the renderer server** (leave it running):

   ```bash
   .venv/bin/python renderer/serve.py
   ```
3. **Start the bridge in demo mode** in a second terminal; no LLM needed:

   ```bash
   .venv/bin/python controller/bridge.py --mode demo
   ```
4. **Open [http://127.0.0.1:8770/renderer/](http://127.0.0.1:8770/renderer/).** Use `127.0.0.1`, not `localhost`, and do not open the HTML file directly. Wait for **Connected · ready**, then click **Start default response**. She smiles, thinks, and returns to neutral.

### 🔇 Test pages that keep her voice

The bridge sends agent speech to the renderer page that connected **most recently**, so an extra page, such as a feature branch on another port, takes her voice from the live avatar. Start a test server with `--no-bridge` on a free port:

```bash
python3 renderer/serve.py --port 8772 --no-bridge
```

It prints `http://127.0.0.1:8772/renderer/?bridge=off`. You can open that URL in any browser. With `?bridge=off`, the page never opens the bridge WebSocket. The status reads **Bridge off (test page)** and the chat bar stays disabled. The model, presets, idle motion, physics and panels all work as usual. The live server on 8770 and its page are left alone. If the port you pick is already in use, `serve.py` exits with a hint to choose another `--port`. You can add `?bridge=off` to any renderer URL by hand too.

## 🤖 Talk to the local LLM

Start `llama-server` with your model on port 8080, for example:

```bash
llama-server -m /path/to/model.gguf --host 127.0.0.1 --port 8080
```

Then restart the bridge in LLM mode (Ctrl+C the demo first):

```bash
.venv/bin/python controller/bridge.py --mode llm
```

Type into the chat bar above her portrait and press **Send**. She remembers earlier turns of the current chat, trimmed to fit the model's context window. Press **New chat** to start over; a reconnect also starts fresh. Details are in [docs/conversation-history.md](docs/conversation-history.md).

The **Chat** section stays permanently open so replies and the floating chat box remain visible. **Speech test**, **Mood presets**, **Independent channels**, **Actions**, **Animation actions**, **Morph audition**, and **Candidates** start collapsed. Click a secondary heading or focus it and press Enter/Space to expand it. Each choice is saved in this browser and restored after reloads and pop-out moves; if browser storage is unavailable, the choices last for the current page only.

Any other OpenAI-compatible server works too — local Ollama / LM Studio, or a cloud or proxy endpoint (OpenAI, OpenRouter, EasyProxy / CLIProxyAPI) with `--llama-url <base>`, `--model <name>` and a key from an environment variable:

```bash
export OPENAI_API_KEY='sk-…'   # bridge only; never sent to the browser
.venv/bin/python controller/bridge.py --mode llm \
  --llama-url https://your-proxy.example/v1 --model your-model-name \
  --context-tokens 65536
```

⚠️ With a non-loopback URL your chat text leaves this machine for that provider. Full options (`--api-key-env`, `--llm-header`, `--allow-no-key`), URL forms, provider examples and troubleshooting are in [docs/external-llm.md](docs/external-llm.md).

## 🎤 Talk to her (voice input)

1. **Install** (once): `python3 -m controller.setup_stt`. This creates `.venv-stt` and downloads Whisper `base.en` at a pinned revision.
2. **Start the renderer server with STT:** `.venv/bin/python renderer/serve.py --stt` (instead of plain `serve.py`).
3. Start the bridge as usual, open the page, click **🎤 Talk** and allow the microphone. Click **■ Stop** when you finish speaking.

The transcript shows up as your chat bubble and goes down the same `{"type":"start","prompt":…}` path as typed chat. The mic is disabled while she is busy, and typing always keeps working. Measurements, options (`--stt-model`, `--stt-threads`), security notes and troubleshooting are in [docs/voice-input.md](docs/voice-input.md).

## 🎙️ Voice and lip sync

1. **Install the tools:**

   ```bash
   sudo apt install ffmpeg
   # Rhubarb: download Rhubarb-Lip-Sync-1.14.0-Linux.zip from its releases page, then
   unzip Rhubarb-Lip-Sync-1.14.0-Linux.zip -d ~/.local/opt/
   ln -s ~/.local/opt/Rhubarb-Lip-Sync-1.14.0-Linux/rhubarb ~/.local/bin/rhubarb
   rhubarb --version
   ```
2. **Install Kokoro (default voice source):**

   ```bash
   python3 -m controller.setup_kokoro
   ```

   This creates `.venv-kokoro` and downloads the Kokoro model and voices into `models/kokoro/`. After setup, Kokoro synthesis runs locally and does not send speech text online.
3. **Check Applio:** it should be installed next to this repository at `../Applio`, with `.venv/bin/python` and the voice model under `logs/Yidhari-zzz/`. For GPU conversion, follow [docs/setup.md](docs/setup.md): **AMD ROCm** uses the separate `../Applio-rocm` install (`--applio-dir ../Applio-rocm`), while **NVIDIA CUDA** uses the standard `../Applio` install.
4. **Choose the Applio RVC device and start the bridge with Kokoro speech:**

   **AMD ROCm RVC GPU, Kokoro CPU:** use the ROCm Applio environment and require a usable RVC GPU:

   ```bash
   .venv/bin/python controller/bridge.py --mode llm --speech \
     --tts kokoro --kokoro-voice af_heart:0.7,af_bella:0.3 --kokoro-speed 1.0 --kokoro-threads 2 \
     --applio-dir "../Applio-rocm" --rvc-device gpu
   ```

   **CPU:** force CPU conversion using the same Applio environment and voice model:

   ```bash
   .venv/bin/python controller/bridge.py --mode llm --speech \
     --tts kokoro --kokoro-voice af_heart:0.7,af_bella:0.3 --kokoro-speed 1.0 --kokoro-threads 2 \
     --applio-dir "../Applio-rocm" --rvc-device cpu
   ```

   Add `--agent` to either command for MCP/agent speech. For the standard
   `../Applio` install, omit `--applio-dir`; keep `--rvc-device cpu` to force CPU,
   or use `--rvc-device gpu` with a working CUDA environment. Optionally add
   `--rvc-threads 4` for CPU conversion.

   `--rvc-device auto` is the default when the flag is omitted: use a visible
   GPU, otherwise CPU. Explicit `gpu` stops at startup if no GPU is available.
   These flags select **Applio RVC only**; Kokoro source TTS defaults to CPU.

   **Optional Kokoro ROCm GPU source (#62, experimental):** on the tested Linux
   Python 3.12 setup, install its separate runtime once:

   ```bash
   python3 -m controller.setup_kokoro_rocm
   ```

   **Both Kokoro and RVC on the GPU:**

   ```bash
   .venv/bin/python -m controller.bridge --mode llm --agent --speech --tts kokoro \
     --kokoro-voice af_heart:0.7,af_bella:0.3 --kokoro-threads 2 \
     --kokoro-device gpu --kokoro-backend native \
     --applio-dir ../Applio-rocm --rvc-device gpu
   ```

   `--rvc-device gpu` alone leaves Kokoro on its CPU default. To require the
   original CPU ONNX source, use `--kokoro-device cpu --kokoro-backend onnx`.
   Choose `--kokoro-device auto --kokoro-backend auto` to try native GPU with a
   visible ONNX CPU fallback. RVC's device remains independently selected.
   For the both-GPU command, wait for **both** `Kokoro worker ready on GPU` and
   `Applio worker ready on GPU`; these are separate warm-ups.
   See [native worker setup, listening results and limits](docs/kokoro-native-worker.md).
   Wait for `Applio worker ready on GPU (rocm …)` or `Applio worker ready on CPU`,
   then chat as usual. She speaks each sentence as soon as it is ready, with her
   mouth following the audio.
5. **Edge fallback (optional):** to compare against the online Edge source instead, start with `--tts edge`:

   ```bash
   .venv/bin/python controller/bridge.py --mode llm --speech --tts edge
   ```

The voice model and Applio settings (RVC pitch, index rate, protect, plus Kokoro voice/speed/threads) are in `ApplioSettings` in [controller/speech.py](controller/speech.py). Use `--pth /path/to/model.pth` and `--index /path/to/model.index` to try another voice model. Kokoro's log goes to `assets/private/speech/kokoro-worker.log`; Applio's own log goes to `assets/private/speech/applio-worker.log`.

For quiet playback, use **Chat → Voice volume** in the renderer. It provides
−24 to +18 dB of listening gain with peak protection, remembers the setting in
this browser, and resets to the existing 0 dB baseline. Start with +6 dB; it
applies to samples, chat and MCP speech without changing Kokoro/RVC input or
restarting the bridge. See [voice volume and measurements](docs/voice-volume.md)
for limits and listening checks.

### 🎛️ Bridge options

| Option               | Default                               | Meaning                                                                        |
| -------------------- | ------------------------------------- | ------------------------------------------------------------------------------ |
| `--mode`           | `demo`                              | `demo` plays a fixed reply; `llm` talks to `llama-server`                |
| `--speech`         | off                                   | Speak replies with TTS → RVC and lip sync                                     |
| `--thinking-filler` | off                                  | Cache “Hmm…” at startup; play once per reasoning reply, before the answer     |
| `--tts`            | `edge` in code; docs use `kokoro` | TTS source. **README's recommended default is `--tts kokoro`** (local) |
| `--kokoro-voice`   | `af_heart:0.7,af_bella:0.3`         | Kokoro voice ID or weighted blend (default chosen by listening, #29)          |
| `--kokoro-speed`   | `1.0`                               | Kokoro speed multiplier                                                        |
| `--kokoro-clause-pause` | `0.25`                         | Seconds of pause Kokoro inserts at commas and other clause breaks (0–0.5)     |
| `--sentence-tail`  | `0.4`                               | Seconds of silence kept after a full sentence (0–0.8); sets the inter-sentence gap |
| `--fragment-tail`  | `0.1`                               | Seconds kept after a fragment split by a mood tag (0–0.8)                      |
| `--kokoro-threads` | `2`                                 | CPU threads inside the selected Kokoro runtime                                |
| `--kokoro-device` | `cpu`                                | `cpu`, required ROCm `gpu`, or `auto` with visible fallback                    |
| `--kokoro-backend` | `auto`                              | `auto`, `onnx` (CPU), or `native` (PyTorch with matching CustomSTFT)            |
| `--kokoro-python` | matching environment                 | Override worker Python; defaults to `.venv-kokoro` or `.venv-kokoro-rocm`       |
| `--plain-voice`    | off                                 | Turn every expressive part off (each also has `--no-…`, e.g. `--no-word-lifts`) |
| `--mood-prosody`   | on                                  | Let each sentence's mood tag nudge Kokoro speed/pauses and RVC pitch (clamped) |
| `--interjection-contours` | on                           | Kokoro: "Aww"/"Ooh" rise then fall via an RVC pitch bend (`--interjection-bend` 8 st; optional `--interjection-hold`) |
| `--word-lifts`     | on                                  | Kokoro: endearments in address ("sweetheart!") and the word before `!` get a rise-fall lift, the word before `?` a rise (`--endearment-bend` 9 st, `--word-lift-bend` 4 st, `--question-rise-bend` 9 st) |
| `--dynamic-emphasis` | on                                | Kokoro: a deeper, drawn-out "buuut…" / skeptical "suuure" (`--drawl-bend` −2 st, `--drawl-stretch` 0.125 s per sound via per-token speed); brighter `*word*` |
| `--quote-voice`    | on                                  | Kokoro: a pause before a `"quote"` and a slight pitch dip across it (`--quote-bend` −2 st) |
| `--emphasis`       | on                                  | Kokoro: `*word*` from the LLM adds a short pause before the word (`--emphasis-pause` 0.12 s) |
| `--punctuation-cadence` | on                             | Gap by ending (`--ellipsis-tail` 0.6, `--exclaim-tail` 0.3, `--question-tail` 0.4 s), louder `!` (`--exclaim-gain` 3 dB), slower `…`, dashes as pauses |
| `--applio-dir`     | `../Applio`                         | Applio install to launch; `../Applio-rocm` enables ROCm GPU RVC              |
| `--pth`            | model under `--applio-dir`          | Applio voice model                                                             |
| `--index`          | index under `--applio-dir`          | Applio voice index                                                             |
| `--rvc-threads`    | `0` (PyTorch default)               | CPU RVC threads; mainly for the CPU Applio path                                |
| `--rvc-device`     | `auto`                              | RVC on `gpu` (stop if none is visible), `cpu` (hide the GPU) or `auto`; the ready line names the backend |
| `--llama-url`      | `http://127.0.0.1:8080`             | Any OpenAI-compatible base URL (or full `…/chat/completions` endpoint); cloud/proxy URLs send chat text off-machine |
| `--model`          | none                                  | Model name/id; required for non-loopback URLs                                  |
| `--api-key-env`    | `OPENAI_API_KEY`                    | Env var holding the upstream API key (bridge only, sent as Bearer)             |
| `--llm-header`     | none                                  | Extra upstream header `Name: Value`; repeatable (never `Authorization`)         |
| `--allow-no-key`   | off                                   | Allow a non-loopback URL with no API key (keyless proxies only)                |
| `--context-tokens` | `/props` or 65536                     | Model context window; pass it for non-loopback servers (not probed)            |
| `--prompt`         | a greeting                            | Prompt for **Start default response**                                    |
| `--port`           | `8765`                              | Bridge WebSocket port                                                          |

### 🚩 CLI flags added / expanded

### Bridge flags

| Flag                    | Purpose                                                                                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--tts {edge,kokoro}` | Selects the TTS source. The bridge code defaults to `edge` for backwards compatibility, but the README's recommended speech command uses `--tts kokoro` for fully local synthesis. |
| `--kokoro-voice`      | Kokoro voice ID, e.g. `af_heart`, or a weighted blend of up to four same-accent voices, e.g. `af_heart:0.7,af_bella:0.3`.                                                           |
| `--kokoro-clause-pause` | Pause Kokoro inserts at clause breaks such as commas (0–0.5 s, default 0.25).                                                                                                       |
| `--sentence-tail` / `--fragment-tail` | Silence kept after a full sentence (default 0.4 s) or a mood-tag fragment (default 0.1 s), 0–0.8 s; these set the gap between clips for Edge and Kokoro.               |
| `--kokoro-speed`      | Kokoro speaking speed multiplier. `1.0` is the baseline.                                                                                                                             |
| `--interjection-contours` / `--interjection-bend` | "Aww"/"Ooh" get a rise-fall pitch bump (±12 st, default 8) and an optional `aww` hold, `--interjection-hold` seconds (default 0 = Kokoro's length) bent into Applio's F0 curve over Kokoro's word timings; see docs/testing-kokoro.md §2e. |
| `--emphasis` / `--emphasis-pause` | The LLM may stress one word per sentence as `*word*`; Kokoro pauses briefly before it (0–0.3 s, default 0.12); see docs/testing-kokoro.md §2d. |
| `--punctuation-cadence` | Punctuation shapes delivery: per-ending gaps, louder exclamations, slower ellipses, dashes as pauses; see docs/testing-kokoro.md §2c.                                         |
| `--mood-prosody`      | Mood tags also shape the voice per sentence: Kokoro speed and clause pause, RVC pitch (±2 semitones); see docs/testing-kokoro.md §2b.                                         |
| `--kokoro-threads`    | CPU ONNX thread count for the Kokoro worker.                                                                                                                                           |
| `--rvc-threads`       | PyTorch CPU thread count for RVC when using the CPU Applio path.                                                                                                                       |
| `--rvc-device`        | `auto` (default), `gpu` or `cpu`. `gpu` fails at startup without a visible GPU; `cpu` hides it. Compare devices with `python -m controller.rvc_check` (docs/setup.md A6).          |
| `--applio-dir`        | Applio installation to launch. Defaults to `../Applio`; use `../Applio-rocm` for ROCm GPU RVC.                                                                                     |
| `--pth`               | Explicit Applio voice model path. If omitted, the default Yidhari model under `--applio-dir` is used.                                                                                |
| `--index`             | Explicit Applio voice index path. If omitted, the default Yidhari index under `--applio-dir` is used.                                                                                |

### Kokoro worker / audition flags

| Flag              | Purpose                                                                    |
| ----------------- | -------------------------------------------------------------------------- |
| `--list-voices` | Lists available Kokoro voices.                                             |
| `--voice`       | Voice ID or blend (`af_heart:0.7,af_bella:0.3`) for standalone Kokoro or audition runs. |
| `--clause-pause` | Clause-break pause in seconds (0–0.5) for standalone Kokoro or audition runs. |
| `--sentence-tail` / `--fragment-tail` | Trim tails for audition runs (0–0.8 s).        |
| `--speed`       | Speed multiplier for standalone Kokoro or audition runs.                   |
| `--threads`     | CPU thread count for standalone Kokoro or audition runs.                   |
| `--text`        | Text to synthesise; can be repeated in audition mode for multiple samples. |
| `--output`      | Output WAV path for standalone Kokoro synthesis.                           |
| `--output-dir`  | Output directory for Kokoro → RVC audition clips and `results.json`.    |
| `--interjection-contours`, `--interjection-bend` | Audition interjection contours (#84). |
| `--emphasis`, `--emphasis-pause` | Audition `*word*` emphasis pauses (#84). |
| `--punctuation-cadence`, `--ellipsis-tail`, `--exclaim-tail`, `--question-tail`, `--exclaim-gain` | Audition punctuation-driven cadence (#84). |
| `--mood` / `--mood-prosody` | Audition moods (`name` or `name:weight`, repeatable) with mood-driven prosody. |
| `--worker`      | Runs Kokoro as the persistent JSON-line worker used by the bridge.         |

## 🧪 Tests

Optional LLM tools (`get_time`, `set_expression`, session `remember` / `recall`)
and keyless Bing RSS web search are described in [LLM companion tools](docs/llm-tools.md).
Start with `--mode llm --tools`; add `--web-search` to enable Bing RSS.
DuckDuckGo remains available via `--search-provider duckduckgo`.
Brave is optional via `--search-provider brave` and `BRAVE_SEARCH_API_KEY`.

```bash
.venv/bin/python -m unittest discover -s tests -v   # bridge, speech pipeline, trimming, alignment (Python 3.11+, ffmpeg)
pip install -r requirements-dev.txt && ruff check    # Python lint (E9, F rules in pyproject.toml; or `uvx ruff check`)
npm ci --ignore-scripts                              # declared Three.js dependency for rig tests
node --test tests/renderer/*.test.mjs                # renderer state, gaze, sway and thinking rig
```

[GitHub Actions CI](.github/workflows/ci.yml) runs Ruff lint, Python unit tests (Python 3.11 and 3.12 with `ffmpeg` and a stub `../Applio` directory), Node renderer tests, and repo hygiene checks on pushes to `master` or `ci/**`, pull requests to `master`, and manual `workflow_dispatch` runs—no private model pack or GPU is required. CI caches the installed `.venv-ci`, `.venv-lint`, and `node_modules` directories keyed by runner OS, exact Python/Node version, and the `hashFiles` digest of `requirements.txt`, `requirements-dev.txt`, and `package-lock.json`, skipping reinstall steps on exact cache hits (and generating a new key whenever any dependency file changes). When optional runtimes or private assets are absent, Python tests automatically skip the Blender pose checks (`YIDHARI_BLENDER`), `onnx` / `kokoro-v1.0-pertoken.onnx` checks, `torch`/`numpy` native Kokoro checks, and `/usr/share/dict/words` spelling checks.

Renderer tests use Node's built-in test runner; the thinking-rig tests also use
the matching Three.js package declared in `package.json`. They build a synthetic
skeleton and do not require the private model pack.

## 📁 Layout

```text
avatar-yidhari/
  README.md
  pyproject.toml
  requirements.txt
  requirements-dev.txt
  requirements-kokoro.txt
  requirements-kokoro-rocm.txt
  requirements-stt.txt
  .github/workflows/ci.yml
  controller/          # 🐍 LLM bridge, speech pipeline, Kokoro/Applio/Whisper workers, trimming, alignment
  renderer/            # 🖥️ browser PMX viewer, chat, voice input, expressions, speech player
  tests/               # 🧪 Python tests, plus tests/renderer/ for Node
  docs/                # 📚 architecture notes and guides
  models/kokoro/       # 🔒 gitignored: downloaded Kokoro model and voices
  models/whisper/      # 🔒 gitignored: downloaded Whisper STT models
  assets/goo/          # 🎨 baked Goo shader textures and inputs (private repo only)
  assets/private/      # 🔒 gitignored: speech samples and replayable turns
  yidhari-mmd/         # 🔒 gitignored: local PMX model pack
```

## 📚 Docs

| Doc                                                              | What's inside                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------- |
| [architecture-v2.md](docs/architecture-v2.md)                     | Design, pipeline details, measurements and TODOs        |
| [setup.md](docs/setup.md)                                         | Install Applio on GPU: AMD ROCm or NVIDIA CUDA          |
| [running-the-bridge.md](docs/running-the-bridge.md)               | Full bridge guide and troubleshooting                   |
| [testing-kokoro.md](docs/testing-kokoro.md)                       | Kokoro setup, audition commands and measurements        |
| [pronunciation.md](docs/pronunciation.md)                         | How a mispronounced word is corrected, with diagrams    |
| [voice-input.md](docs/voice-input.md)                             | Mic → local Whisper STT: setup, measurements, security |
| [talk-with-yidhari.md](docs/talk-with-yidhari.md)                 | Design: live mic, "Hi Yidhari!" wake, sister routing (#352, #353) |
| [conversation-history.md](docs/conversation-history.md)           | Chat memory, context budget, New chat and reconnects   |
| [external-llm.md](docs/external-llm.md)                           | Cloud / proxy OpenAI-compatible LLMs, API keys, headers |
| [agent-voice.md](docs/agent-voice.md)                             | Coding agent → MCP → Yidhari speech (issue #27)         |
| [chat-markdown.md](docs/chat-markdown.md)                         | Markdown in the chat log and how it stays safe (#89)    |
| [pmx-morph-catalog.md](docs/pmx-morph-catalog.md)                 | Every PMX facial morph                                  |
| [gaze-tracking.md](docs/gaze-tracking.md)                         | Cursor + webcam gaze tracking design (issue #6)         |
| [body-sway.md](docs/body-sway.md)                               | Slow sine-wave body sway design (issue #4)              |
| [physics.md](docs/physics.md)                                   | Hair, tail and accessory physics; body groups (#37)     |
| [idle-behaviours.md](docs/idle-behaviours.md)                   | Idle, sleepy and wake-up states and settings (#71)      |
| [thinking-pose.md](docs/thinking-pose.md)                       | Thinking-pose arm targets and bust clearance (#217)     |
| [animation-transitions.md](docs/animation-transitions.md)         | Smooth, interruptible transitions and layer rules (#54) |
| [pop-out-window.md](docs/pop-out-window.md)                       | Floating window, Firefox popup, platform limits (#52)   |
| [shared-expression-catalog.md](docs/shared-expression-catalog.md) | Mood presets used by the LLM                            |
| [issue-labels.md](docs/issue-labels.md)                           | Issue priority, difficulty and emoji labels             |

The plan for upcoming features is in the [🗺️ roadmap issue #21](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/21).

## 🔒 Privacy and safety

- The bridge listens only on `127.0.0.1` and accepts only the renderer's origin.
- LLM output is treated as untrusted: only catalog mood names are accepted, and text is shown as plain text.
- Voice input is transcribed locally (`serve.py --stt`); `POST /stt` accepts only the renderer's own origin, recordings are deleted right after transcription, and no audio crosses the bridge WebSocket.
- With `--speech --tts kokoro`, speech text stays on your machine and is converted locally. With `--speech --tts edge`, each sentence is sent to Edge TTS online. Chat without `--speech` stays on your machine with a loopback `--llama-url`; a cloud/proxy URL sends prompts and history to that provider (see [docs/external-llm.md](docs/external-llm.md)). API keys live only in the bridge's environment, never in the browser or repo.
- With `--agent`, only processes running as your user can reach the agent socket (mode 0700 directory, peer uid checked). Agent text is untrusted input: it is capped, stripped of control characters and rate limited.

## 🖥️ Hardware notes

- Chip: AMD Ryzen AI MAX+ 395 (Strix Halo)
- Memory: soldered LPDDR5X-8000, 256-bit bus
- Peak bandwidth: 256 GB/s theoretical
- Unified memory shared by CPU, RDNA 3.5 iGPU, and XDNA 2 NPU
- Constraint to watch: iGPU compute contention, not memory bandwidth

## 🧑‍💻 Editor

The page loads Three.js from a CDN. For VS Code hover and completion, install the matching local package:

```bash
npm install
```

`jsconfig.json` points the JavaScript language service at `renderer/`. `node_modules/` is gitignored.

## 📜 License

Copyright © 2026 arctic-cheetah

This program is free software: you can redistribute it and/or modify it under the terms of the **GNU Lesser General Public License** as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the [GNU Lesser General Public License](https://www.gnu.org/licenses/lgpl-3.0.html) for more details. The LGPLv3 builds on the [GNU General Public License v3](https://www.gnu.org/licenses/gpl-3.0.html).

SPDX identifier: `LGPL-3.0-or-later`

**Not covered by this license:** the Yidhari PMX model pack (`yidhari-mmd/`, third-party, gitignored, and not redistributable), voice models and audio, and external tools used alongside this project (Applio, Rhubarb Lip Sync, Edge TTS, llama.cpp and Three.js), which keep their own licenses and terms.
