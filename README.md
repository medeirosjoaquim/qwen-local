# qwen-local

**Run Qwen — or any GGUF model — locally, fully self-contained.**
A llama.cpp server, a terminal chat, one-shot questions, a resumable model downloader and an
OpenAI-compatible API in one folder, with defaults that just work for Qwen. Nothing is installed
system-wide, every cache stays inside, and deleting the folder removes everything.

- **Any GGUF model** — tuned for Qwen3.5; [suggested models](#suggested-models) from 0.8B to 35B, or bring your own
- **Zero installs** — binaries, models, caches, logs and sessions live in this folder; no `sudo`, nothing in `~/.cache`
- **OpenAI-compatible API** — streaming, tool calls, JSON schema; works with OpenCode, pi and the OpenAI SDKs
- **Terminal chat UI** — Markdown, reasoning trace, saved sessions, model and context switching from inside the app
- **GPU-aware** — picks your CUDA, Vulkan or CPU build; context presets that fit an 8 GB card; out-of-memory hints; VRAM verified released on stop

## Quick start

```bash
git clone https://github.com/medeirosjoaquim/qwen-local.git && cd qwen-local

TAG=$(curl -sL https://github.com/ggml-org/llama.cpp/releases/latest/download/nightly-tag.txt)   # e.g. b13368
BASE=https://github.com/ggml-org/llama.cpp/releases/download/$TAG

mkdir -p llama.cpp/cuda-12.8                                    # NVIDIA GPU; Vulkan / CPU: see Install
curl -L $BASE/llama-$TAG-bin-ubuntu-cuda-12.8-x64.tar.gz        | tar -xz -C llama.cpp/cuda-12.8 --strip-components=1
curl -L $BASE/cudart-llama-$TAG-bin-ubuntu-cuda-12.8-x64.tar.gz | tar -xz -C llama.cpp/cuda-12.8 --strip-components=1

./gguf-get.sh unsloth/Qwen3.5-4B-GGUF Qwen3.5-4B-Q6_K.gguf      # 3.5 GB; resumable
./start.sh                                                      # loads on the GPU, waits until ready
./ask.sh "Explain KV caches in two sentences"
./chat                                                          # terminal UI (needs Node.js 24+: cd tui && npm ci)
./stop.sh
```

Other GPUs, no GPU, other models: [Install](#install). The API is OpenAI-compatible at `http://127.0.0.1:8085/v1`.

## Contents

[Requirements](#requirements) · [Install](#install) · [Everyday use](#everyday-use) · [Which model is loaded](#which-model-is-loaded) ·
[Suggested models](#suggested-models) · [Server options](#server-options) · [TUI](#tui-chat) · [OpenAI-compatible API](#openai-compatible-api) ·
[Coding agents](#using-it-from-coding-agents) · [Updating llama.cpp](#updating-llamacpp) · [Troubleshooting](#troubleshooting) · [Removing](#removing)

## What's in the folder

| path                    | what                                                                       |
|-------------------------|----------------------------------------------------------------------------|
| `env.sh`                | `source` it — puts llama.cpp on PATH and points every cache in here          |
| `start.sh` / `stop.sh`  | server in the background (`--foreground` for Ctrl-C); stop proves the GPU memory is released |
| `chat`                  | terminal chat UI (built with [vercel-labs/tui](https://github.com/vercel-labs/tui), code in `tui/`) |
| `ask.sh`                | one-shot question against the running server                                |
| `gguf-get.sh`           | resumable downloader for any GGUF on Hugging Face                           |
| `server.json`           | which model, context size, KV cache type, slots — written by the TUI, read by `start.sh` (yours, not in git) |
| `chats/`                | `qwen35-english.jinja` — Qwen3.5 chat template + English-enforcement tweak   |
| `llama.cpp/<backend>/`  | the llama.cpp build you download (not in git)                               |
| `models/<hf-repo>/`     | GGUF files, same path as on Hugging Face (not in git)                       |
| `tui/`                  | the chat UI's TypeScript source                                             |
| `sessions/`             | TUI conversations, one JSONL per chat (created on the first message)        |
| `logs/`, `run/`         | server + download logs; the PID and pre-start VRAM baseline                 |
| `.venv/`                | optional Python venv for the `hf` CLI                                       |
| `hf/`                   | Hugging Face / llama.cpp / CUDA caches (normally `~/.cache`, `~/.nv`)      |

## Requirements

- **Linux x86_64** (the prebuilt llama.cpp binaries; WSL2 works). The scripts are bash and use `/proc`.
- `bash` 4+, `curl`, `tar`, `python3` (standard library only).
- A GPU is optional: an **NVIDIA** card with a driver new enough for the build you pick (the
  `CUDA Version` shown by `nvidia-smi` must be at least the one in the build's name, e.g. 12.8), or
  **any** GPU via the Vulkan build, or no GPU at all (slow, but it works).
- **Node.js 24+** only for the `./chat` TUI. The server, the web UI and `ask.sh` need nothing else.
- Disk: ~1.2 GB for the CUDA build (75 MB Vulkan, 20 MB CPU) plus the model. RAM: at least the model
  size, plus room for the context when it does not fit in VRAM.

## Install

### 1. Get this folder

```bash
git clone https://github.com/medeirosjoaquim/qwen-local.git && cd qwen-local
```

### 2. Get llama.cpp

Prebuilt binaries come from <https://github.com/ggml-org/llama.cpp/releases>. Each build is a folder
under `llama.cpp/`; `env.sh` picks one automatically (see the comment there). `nightly-tag.txt` names
the current build:

```bash
TAG=$(curl -sL https://github.com/ggml-org/llama.cpp/releases/latest/download/nightly-tag.txt)   # e.g. b13368
BASE=https://github.com/ggml-org/llama.cpp/releases/download/$TAG

# NVIDIA GPU: the build plus the CUDA runtime libraries it loads (two archives, one folder)
mkdir -p llama.cpp/cuda-12.8
curl -L $BASE/llama-$TAG-bin-ubuntu-cuda-12.8-x64.tar.gz       | tar -xz -C llama.cpp/cuda-12.8 --strip-components=1
curl -L $BASE/cudart-llama-$TAG-bin-ubuntu-cuda-12.8-x64.tar.gz | tar -xz -C llama.cpp/cuda-12.8 --strip-components=1

# any GPU (AMD, Intel, NVIDIA) or an NVIDIA driver too old for the CUDA build
mkdir -p llama.cpp/vulkan
curl -L $BASE/llama-$TAG-bin-ubuntu-vulkan-x64.tar.gz | tar -xz -C llama.cpp/vulkan --strip-components=1

# no GPU
mkdir -p llama.cpp/cpu
curl -L $BASE/llama-$TAG-bin-ubuntu-x64.tar.gz | tar -xz -C llama.cpp/cpu --strip-components=1
```

`arm64` machines replace `x64` with `arm64` in the archive names; newer builds than `nightly-tag.txt`
are on the releases page (every `b<N>` release has the same assets). Check:

```bash
source env.sh && llama-server --version
```

### 3. Get a model

```bash
./gguf-get.sh unsloth/Qwen3.5-4B-GGUF Qwen3.5-4B-Q6_K.gguf     # 3.5 GB, the default suggestion
```

It resumes after a drop or Ctrl-C, and lands in `models/<repo>/<file>`. Any other GGUF: same command.
Optional, for the `hf` CLI (search, whole repos, other files):

```bash
python3 -m venv .venv && .venv/bin/pip install huggingface_hub      # or: uv venv .venv && uv pip install --python .venv/bin/python huggingface_hub
```

### 4. Start

```bash
./start.sh                      # loads the model fully onto the GPU, 64k context, waits until ready
./ask.sh "Explain KV caches in two sentences"
./chat                          # terminal chat UI (Node.js 24+: cd tui && npm ci once)
./stop.sh
```

## Everyday use

```bash
./start.sh                      # in the background; says "already running" if it is
./start.sh --reasoning on       # thinking for clients that don't ask; the default is off (TUI/ask.sh still think)
# → web UI      http://127.0.0.1:8085
# → API         http://127.0.0.1:8085/v1   (OpenAI-compatible, see below)

./ask.sh "..."                  # English, thinking on (default)
./ask.sh -n "..."               # skip the <think> phase: fast
./ask.sh -t "..."               # show the reasoning trace too

./stop.sh                       # SIGTERM (SIGKILL after 30 s), then verifies nvidia-smi is back at the
                                # pre-start baseline; exits 1 if the process could not be killed
```

`start.sh` is idempotent, records its PID in `run/server.pid`, logs to `logs/server.log`, and
`PORT=8086 ./start.sh` picks another port. Any `llama-server` flag passes through, after a model path or
on its own: `./start.sh -c 32768`, `./start.sh models/<repo>/<file>.gguf -ngl 11`.
`./start.sh --foreground` runs the same server in the foreground (live log, Ctrl-C stops it).
If another app needs the GPU at the same time, `./start.sh -c 32768 -ctk q8_0 -ctv q8_0` halves the
KV cache; `start.sh` lists other GPU users up front and prints a hint on a CUDA out-of-memory.

## Which model is loaded

`start.sh` takes the first of:

1. **a path as the first argument** — `./start.sh models/unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf`
2. **`"model"` in `server.json`** — the model picked in the TUI (`f2`) is remembered here, so it stays
   the default across restarts and reboots
3. **the only GGUF under `models/`** — the common case after the first download

With several files under `models/` and no choice made, it lists them and exits. Every GGUF is listed
in the TUI's Models view (`f2`, `enter` loads it) — one download is enough to start.

```json
{ "model": "models/unsloth/Qwen3.5-4B-GGUF/Qwen3.5-4B-Q6_K.gguf", "context": 65536, "kv": "q8_0", "parallel": 1, "extra": [] }
```

## Suggested models

Regular releases, official weights. Sizes are the download; VRAM is roughly file size + 0.5–1 GB
(compute) + the KV cache for your context ([table below](#context-and-kv-cache)). `tok/s` figures were
measured on an 8 GB laptop GPU with the 4B model at Q6_K.

**Qwen3.5** — current generation: hybrid reasoning (`<think>`), 262k context, multilingual. Qwen
publishes no GGUFs for it; these are straight quants of the official weights by
[unsloth](https://huggingface.co/unsloth) (`lmstudio-community` and `mradermacher` have the same files).

| model          | repo · file                                     | size  | VRAM to run it fully on GPU |                                    |
|----------------|-------------------------------------------------|------:|-----------------------------|------------------------------------|
| Qwen3.5-0.8B   | `unsloth/Qwen3.5-0.8B-GGUF` · `Qwen3.5-0.8B-Q8_0.gguf` | 0.8 GB | any                          | tiny, instant                      |
| Qwen3.5-2B     | `unsloth/Qwen3.5-2B-GGUF` · `Qwen3.5-2B-Q6_K.gguf`     | 1.6 GB | 4 GB                         |                                    |
| **Qwen3.5-4B** | `unsloth/Qwen3.5-4B-GGUF` · **`Qwen3.5-4B-Q6_K.gguf`** | 3.5 GB | 6 GB (32k) · 8 GB (64k)      | **the default**: ~90 tok/s, 5.1 GB at 64k |
| Qwen3.5-9B     | `unsloth/Qwen3.5-9B-GGUF` · `Qwen3.5-9B-Q4_K_M.gguf`  | 5.7 GB | 8 GB (32k) · 12 GB           | better quality, still fast         |
| Qwen3.5-27B    | `unsloth/Qwen3.5-27B-GGUF` · `Qwen3.5-27B-Q4_K_M.gguf` | 16.7 GB | 24 GB, or split GPU/RAM      |                                    |
| Qwen3.5-35B-A3B| `unsloth/Qwen3.5-35B-A3B-GGUF` · `Qwen3.5-35B-A3B-Q4_K_M.gguf` | 22 GB | 32 GB, or mostly RAM | mixture of experts, 3B active: fast in RAM |

**Qwen3** — previous generation: 32k context, hybrid reasoning. Official GGUFs from `Qwen`:

| model     | repo · file                              | size  |
|-----------|------------------------------------------|------:|
| Qwen3-4B  | `Qwen/Qwen3-4B-GGUF` · `Qwen3-4B-Q6_K.gguf`  | 3.3 GB |
| Qwen3-8B  | `Qwen/Qwen3-8B-GGUF` · `Qwen3-8B-Q4_K_M.gguf` | 5.0 GB |
| Qwen3-14B | `Qwen/Qwen3-14B-GGUF` · `Qwen3-14B-Q6_K.gguf` | 12.1 GB |

**Other families** work identically — any GGUF on Hugging Face. Examples: Gemma 3
(`unsloth/gemma-3-4b-it-GGUF` · `gemma-3-4b-it-Q6_K.gguf`), Llama 3.1 (`unsloth/Llama-3.1-8B-Instruct-GGUF`
· `Llama-3.1-8B-Instruct-Q6_K.gguf`). The Qwen-specific bits (thinking mode, the English template) simply
do not apply to them.

**Quantisation:** `Q6_K` is the sweet spot — near-lossless and leaves room for a long context. `Q4_K_M`
when VRAM is tight (a visible but small loss). `Q8_0` costs ~30% more memory for a marginal gain.
`UD-Q6_K_XL` etc. are unsloth's dynamic quants: a little better per bit, a little larger. Prefer the
`-Q6_K` / `-Q4_K_M` file names above; `-split-a/-b` files are one model in parts — download both, then
`llama-gguf-split --merge a.gguf b.gguf out.gguf`.

### What fits where

| model size | quant       | file     | how it runs                                                       |
|-----------:|-------------|----------:|-------------------------------------------------------------------|
| ≤ 4 B      | Q6_K / Q8_0 | ≤ 4.5 GB | fully on GPU, 40–100+ tok/s on an 8 GB card                         |
| 7–9 B      | Q4_K_M      | ~5–6 GB  | fully on an 8–12 GB card (32k), or a few layers on the CPU on 8 GB |
| 13–14 B    | Q4_K_M      | ~9 GB    | mostly on GPU (small CPU spill, `-ngl` tuned) or Q3/IQ4_XS fully   |
| 27–35 B    | Q4_K_M      | ~17–22 GB | ~1/2 on GPU, rest in RAM: ~5–8 tok/s                               |
| 70 B+      | Q4_K_M      | ~40 GB   | ~1/8 on GPU, rest in RAM: **1–2 tok/s**; needs the RAM to match     |

Big models are usable for patient/background work, not conversation. Tuning `-ngl` for a partial
offload: start low, watch `nvidia-smi` while `./ask.sh -n "hi"` runs, raise until VRAM is nearly full;
if loading fails with a CUDA out-of-memory error, lower it again.

## Server options

### Context and KV cache

`server.json` sets the server's context size, KV cache type and slot count; `start.sh` reads it
(fallback 64k / q8_0 / 1 slot) and CLI flags still override it. Press `f3` in the TUI to pick a preset:
it writes the file, restarts the server, and keeps OpenCode's window below the server's context
(`limit.context` = context − 12% with a 16k floor, never below 24k), which compaction needs.

Reference for a 4B model at Q6_K on an 8 GB card (~7.7 GB usable), one slot, all layers on GPU:

| KV cache | fits up to | VRAM                                     |                                    |
|----------|-----------:|------------------------------------------|------------------------------------|
| q8_0     | 160k        | 4.9 GB @64k, 6.2 GB @128k, 6.9 GB @160k  | near-lossless; **the default is 64k** |
| f16      | 96k         | 6.6 GB @96k                              | exact cache                        |
| q4_0     | 256k        | 6.1 GB @192k, 7.0 GB @256k               | some quality loss at long range    |
| in RAM (`--no-kv-offload`, f16) | 256k | 4.7 GB | exact cache, **but attention then runs on the CPU: 10 tok/s short, 4 tok/s at 98k** |

Moving only some layers to the CPU does not help at the longest contexts: compute buffers (~2 GB) plus
even three quarters of the KV on the GPU do not fit. Beyond the VRAM wall the practical limit is
quality and time: a 4B model degrades far out in a 200k context, and a cold 100k prefill takes ~35 s
(cached prefixes only reprocess the new tokens). For coding agents 64k is a sensible default; 128k
(q8_0) for large refactors. A bigger model has a bigger KV cache: start at 32k and raise.

### Thinking mode

Qwen3.5 and Qwen3 are hybrid-reasoning models; the chat template enables `<think>` by default and
llama-server splits it into `message.reasoning_content`. Thinking runs at the same speed but can
produce thousands of tokens. The server therefore defaults to **no thinking unless a client asks** —
the TUI and `ask.sh` ask, agent harnesses get 0.4 s tool calls instead of minutes. To change:

- server-wide default: `./start.sh --reasoning on`
- per request: `"chat_template_kwargs": {"enable_thinking": false}` in the JSON body
  (`true` re-enables thinking even under the default; `ask.sh -n` uses this). Models whose template has
  no such switch ignore it.

### English

Qwen3.5 is bilingual (zh/en) with no language switch, and it **mirrors the user's language**: a German
or Chinese prompt gets a German or Chinese answer, no matter what the system prompt says (tested —
system-prompt wording is ignored in no-think mode). The one lever that works in both modes is an
instruction *inside the user turn*. So `start.sh` auto-loads `chats/qwen35-english.jinja` for any
`qwen35` GGUF: the stock template with one line added that appends
*"(Note: write your answer in English even though the question is in another language.)"* to the last
user message. It applies to the web UI, `ask.sh` and raw API calls alike; `ENGLISH=0 ./start.sh` turns it
off. Other architectures keep their own template.

The wording matters: a blunt "(Reply in English only.)" makes thinking mode second-guess itself for
thousands of tokens when the question *asks* for another language; the "even though" phrasing resolves
the conflict. Questions that explicitly request a non-English answer still take noticeably longer in
thinking mode — that's the model deliberating.

## TUI: `./chat`

A terminal chat client for the server, built with [vercel-labs/tui](https://github.com/vercel-labs/tui)
(TypeScript). It is laid out like a web app, in Monokai colours: a header bar with status pills, a
sidebar menu, the selected view in the main pane, and a status bar for hints and notices.

```bash
cd tui && npm ci        # once: dependencies (Node.js 24+, which `chat` also looks for under nvm)
./chat                  # if the server is stopped, the first message starts it and then sends
```

**Views** (sidebar: `tab` to reach it, `↑`/`↓` to move, which switches the view; `esc` returns to chat):

| view | key | what it holds |
|---|---|---|
| Chat | f6 | the conversation as Markdown and the composer box |
| Sessions | f5 | saved conversations (`sessions/*.jsonl`); `enter` opens one and continues in it |
| Models | f2 | every GGUF under `models/`; `enter` loads it (restarts the server, remembers it in `server.json`) |
| Server | f3 | status, `start` / `stop` / `restart`, and the context & KV cache presets (`enter` applies) |
| Settings | f4 | thinking, reasoning display, the English template, the system prompt |
| Help | f1 | keys and slash commands |

| key | |
|---|---|
| enter / shift+enter | send / new line |
| esc | stop generating, or leave a view for chat |
| ctrl+t | thinking on/off — per request. A reasoning model thinks for thousands of tokens even on simple questions; off is ~50× faster |
| ctrl+r | show/hide the reasoning of finished answers |
| ctrl+s | start/stop the server |
| ctrl+n | new chat |
| ctrl+c | quit (the server keeps running; `./stop.sh` stops it) |

Slash commands: `/help` `/new` `/retry` `/think on|off` `/model` `/server start|stop|restart` `/system <text>` `/quit`.
The mouse is on for the transcript: the wheel scrolls it and a click focuses a part; hold Shift to select
text with the terminal. Every turn is appended to `sessions/<timestamp>.jsonl`.

Code in `tui/`: `llama.ts` (server client: health, model list, start/stop through the scripts, SSE streaming),
`app.ts` (state, view, keys), `main.ts` (entry). The folder is located from the launcher, so it works
from anywhere. `npm run snapshot` renders the UI headlessly against a fake server (`node snapshot.ts live`
against the real one); `npm run check` typechecks. Errors also go to `logs/tui.log` (a compiled app has
no console to print an uncaught exception to).

**Native build (optional):** `cd tui && npm run build` compiles the app with scriptc (`tui build`) to
`tui/qwen-chat`, a ~7 MB x86-64 executable that starts in ~10 ms with ~6 MB of memory (Node: 80 ms,
98 MB). `./chat` runs it whenever `qwen-chat.sources` (a hash of the sources, written by the build)
still matches, and falls back to Node after an edit until you rebuild. Building needs `clang` and `lld`;
the script puts `tui/toolchain/usr/lib/llvm-21/bin` first on PATH, so an LLVM unpacked there is used
without root. `npm run build -- --static` also links libc in.

## OpenAI-compatible API

`start.sh` runs `llama-server`, which speaks the OpenAI API (and a bit more). No key is needed — pass any
string when a client insists on one. With one model loaded the model name in a request is ignored.

| | |
|---|---|
| Base URL | `http://127.0.0.1:8085/v1` |
| Model id | the GGUF file name without `.gguf`, e.g. `Qwen3.5-4B-Q6_K` — from `GET /v1/models` |
| Endpoints | `POST /v1/chat/completions` (SSE streaming, `tools`, `tool_choice`, `response_format` JSON schema) · `POST /v1/completions` · `POST /v1/responses` · `POST /v1/messages` (Anthropic format) · `GET /v1/models` · `GET /health` |

```bash
curl http://127.0.0.1:8085/v1/chat/completions -H 'Content-Type: application/json' -d '{
  "model": "Qwen3.5-4B-Q6_K",
  "messages": [{"role": "user", "content": "Hello"}], "stream": true}'

# Python OpenAI client
#   client = OpenAI(base_url="http://127.0.0.1:8085/v1", api_key="local")
```

What a harness should know:

- **Thinking is off by default** (see above). When it is on, the thoughts come back as
  `message.reasoning_content` (DeepSeek-style; `reasoning_content` deltas when streaming). Standard OpenAI
  clients ignore that field, but every tool call then takes seconds instead of ~0.4 s. For agent / tool
  use, keep the default and ask for thinking per request only where it helps.
- Tool calls are standard `tool_calls` with JSON `arguments`; `tool_choice` `auto` / `none` / `required` /
  a named function all work, as does `parallel_tool_calls`. Tool schemas are validated strictly — a malformed
  one gets a precise 4xx/5xx naming the offending schema path.
- English is enforced server-side by the chat template for Qwen3.5 (above), so it applies to harness
  requests too.

## Using it from coding agents

### OpenCode

Provider `llama-local` in `~/.config/opencode/opencode.json` — the model key must match the model id
above; the TUI keeps its `limit.context` in sync with the server's context (`f3`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "llama-local": {
      "name": "llama.cpp (local)",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:8085/v1", "apiKey": "local" },
      "discovery": { "format": "openai", "path": "/v1/models" },
      "models": {
        "Qwen3.5-4B-Q6_K": {
          "name": "Qwen3.5-4B (local)",
          "type": "chat",
          "capabilities": { "tools": true, "reasoning": { "supported": false }, "input": ["text"], "output": ["text"], "temperature": true },
          "compatibility": { "reasoningField": "none" },
          "limit": { "context": 49152, "output": 8192 },
          "cost": { "input": 0, "output": 0 }
        }
      }
    }
  },
  "compaction": { "auto": true, "buffer": "15%", "keep": { "tokens": 15000 } },
  "tool_output": { "max_bytes": 24000, "max_lines": 800 },
  "plugins": ["~/.config/opencode/plugins/llama-local-keepalive"]
}
```

Pick **llama-local/Qwen3.5-4B-Q6_K** in the model picker, or
`opencode run -m llama-local/Qwen3.5-4B-Q6_K "..."`. Any other model you start shows up under the same
provider through `discovery`.

What the settings above are for — measured with a 4B model and a 64k context:

- **One server slot (`-np 1`, the default).** llama-server's parallel slots share one unified KV cache.
  OpenCode sends its agent turn, a background compaction and title generation *concurrently*; with the
  default 4 slots the sum of those requests overflowed the context and every in-flight request failed with
  `Context size has been exceeded.` — including the compaction. Serialized, each request is checked
  against the whole context alone.
- **The server context must be larger than OpenCode's window.** llama-server rejects any request where
  `prompt + max_tokens > n_ctx` by even one token; OpenCode's summary requests carry the whole conversation
  plus a `max_tokens` equal to the buffer, and its token estimate for tool output runs a little low. So
  the server runs 64k while OpenCode is told 48k.
- OpenCode's own system prompt plus ~12 tool definitions cost ~7.6k tokens before any work. In thinking
  mode every step also re-sent thousands of reasoning tokens, hence the server default of no thinking;
  set `"compatibility": { "reasoningField": "none" }` on the model to stop OpenCode from carrying
  reasoning along.
- `tool_output.max_bytes` 24000 (default 51200) and `max_lines` 800 keep one step from jumping the trigger.
- Verified: a session that reads twelve 79 KB files grows to ~37k tokens, automatic compaction then replaces
  the history with a summary (the next request drops to ~12k) and the session finishes correctly.
- **Why not 32k:** OpenCode's system prompt plus tools cost ~7.6k tokens and it keeps a 15k tail beside a
  summary, so in a 24k window the conversation is back over the compaction trigger right after every
  compaction: measured 42 automatic compactions in an hour with the model repeating its last output each
  time. The TUI scales OpenCode's reserve and kept tail down for windows under 40k (32k → reserve 4k,
  keeps 4k), but 64k or more is where OpenCode has room to work; that is the default.

<details>
<summary><strong>Self-healing server</strong> — an OpenCode plugin that starts the server when it is down</summary>

An OpenCode plugin (2.2.5+) can run `./start.sh` before a `llama-local` request when nothing answers
on `/health`, so a reboot, a `./stop.sh` or a crash costs a few seconds instead of an `ECONNREFUSED`.
Save as `~/.config/opencode/plugins/llama-local-keepalive/index.js`, adjust the path, and list the
folder under `plugins` in `opencode.json`:

```js
// llama-local-keepalive: starts the local llama.cpp server when it is down. Needs OpenCode 2.2.5+ (session hooks).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
const ROOT = process.env.DOJO ?? "/path/to/this/folder";          // <-- the folder with start.sh
const HEALTH = `http://127.0.0.1:${process.env.PORT ?? 8085}/health`;
const PROVIDER = "llama-local";
async function isUp() {
  try { await fetch(HEALTH, { signal: AbortSignal.timeout(800) }); return true; } catch { return false; }
}
let starting = null;                                               // concurrent requests share one start
function start() {
  if (starting) return starting;
  const script = `${ROOT}/start.sh`;
  starting = (async () => {
    if (!existsSync(script)) return false;
    await new Promise((resolve) => {
      const child = spawn(script, [], { cwd: ROOT, stdio: ["ignore", "ignore", "ignore"] });
      const timer = setTimeout(() => { child.kill("SIGTERM"); resolve(); }, 5 * 60_000);
      child.on("close", () => { clearTimeout(timer); resolve(); });
      child.on("error", () => { clearTimeout(timer); resolve(); });
    });
    return isUp();
  })().finally(() => { starting = null; });
  return starting;
}
export async function ensureServer() { return (await isUp()) ? true : start(); }
export default {
  id: "llama-local.keepalive",
  async setup(context) {
    const registration = await context.session.hook(
      "http.request",
      async (event) => { if (event.model?.providerID === PROVIDER) await ensureServer(); },
      { providerID: PROVIDER },
    );
    return () => registration.dispose();
  },
};
```

</details>

### pi

Merge into `~/.pi/agent/models.json` (reload with `/model`) — an `openai-completions` endpoint with
the model listed explicitly:

```json
{
  "$schema": "https://pi.dev/schemas/models.schema.json",
  "providers": {
    "qwen-local": {
      "baseUrl": "http://127.0.0.1:8085/v1",
      "api": "openai-completions",
      "apiKey": "local",
      "compat": {
        "thinkingFormat": "chat-template",
        "chatTemplateKwargs": { "enable_thinking": { "$var": "thinking.enabled" } }
      },
      "models": [
        { "id": "Qwen3.5-4B-Q6_K", "name": "Qwen3.5-4B (local)",
          "reasoning": true, "contextWindow": 32768, "maxTokens": 8192,
          "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 } }
      ]
    }
  }
}
```

- **The `compat` block is what makes thinking work.** The server defaults to no thinking and expects a
  client to ask for it per request ([Thinking mode](#thinking-mode)); `thinkingFormat: "chat-template"`
  with `enable_thinking` bound to `thinking.enabled` routes pi's thinking toggle straight into
  `chat_template_kwargs`. `reasoning: true` alone would only advertise the capability — without the
  mapping pi would always get no-think answers.
- `contextWindow` is deliberately under the server's 64k: llama-server rejects any request where
  prompt + `max_tokens` exceeds the context, and pi's compaction needs headroom — the same reason the
  TUI gives OpenCode 48k.
- The model id is the GGUF file name without `.gguf` (`GET /v1/models`). Any other model started with
  `start.sh` works under the same provider once added to `models`.

## Updating llama.cpp

Repeat [2. Get llama.cpp](#2-get-llamacpp) with the new tag into `llama.cpp/cuda-<new>/` (keep the old
folder for a moment), delete the old folder once it works. If the folder name changes (a new CUDA
version), nothing else needs editing: `env.sh` picks the newest `cuda-*`, or `LLAMA_BACKEND=<name>` picks
one for a shell.

## Troubleshooting

- **`model not found` / `several GGUFs under models/`** — see [Which model is loaded](#which-model-is-loaded).
- **CUDA out of memory while loading** — `./start.sh -c 16384 -ctk q8_0 -ctv q8_0`, or `-ngl N` to keep
  some layers in RAM; `start.sh` prints who else is on the GPU.
- **`CUDA driver version is insufficient`** — the build needs a newer driver: use the `cuda-12.8` build
  instead of a newer one, or the Vulkan build.
- **`port 8085 is already in use`** — `PORT=8086 ./start.sh`.
- **A flag is rejected** — `llama-server --help` lists the flags of the build you have; older builds lack
  newer ones.

## Removing

`./stop.sh`, then delete the folder. Nothing was written outside it (except, optionally, the OpenCode
and pi configs above).
