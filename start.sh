#!/usr/bin/env bash
# Start llama-server with this folder's defaults.
#
#   ./start.sh                    in the background; waits until ready, prints the URL (stop: ./stop.sh)
#   ./start.sh --foreground       in the foreground, Ctrl-C stops (same flags, live log in the terminal)
#   ./start.sh --reasoning on     any llama-server flag, on its own or after a model path
#   ./start.sh models/x.gguf      another model for this run (which model: see below)
#   PORT=8086 ./start.sh          other port (prefer this over --port)
#   f3 in ./chat                  pick context size and KV cache type (writes server.json, restarts)
#
# Which model: a path as the first argument, else "model" in server.json, else the only GGUF under models/.
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
RUN="$DOJO/run"; PIDFILE="$RUN/server.pid"; LOG="$DOJO/logs/server.log"; TIMEOUT="${START_TIMEOUT:-300}"
mkdir -p "$RUN" "$DOJO/logs"
case "${1:-}" in -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; esac

FOREGROUND=0; args=()
for a in "$@"; do case "$a" in --foreground|-f) FOREGROUND=1 ;; *) args+=("$a") ;; esac; done
set -- ${args[@]+"${args[@]}"}

# ---- the server command (single place for the defaults) ----------------------------------------
# -ngl all : every layer in VRAM (override with -ngl N for models bigger than 8 GB)
# -fa on   : flash attention (required by Qwen3.5's hybrid linear/full attention; less memory for other models)
# --reasoning off : no <think> unless a client asks (chat_template_kwargs enable_thinking) - the TUI and
#                   ask.sh do, so they keep thinking; agent harnesses get 0.4 s tool calls instead of minutes.
#                   ./start.sh --reasoning on restores the old default.
# -np 1     : ONE server slot. OpenCode sends its agent turn, a background compaction and title generation
#            concurrently; with the default 4 slots sharing one unified KV cache their sum overflowed the
#            context and every in-flight request failed with 'Context size has been exceeded.' - including
#            the compaction. Serialized, each request is checked against the full context alone.
# -c 65536 -ctk q8_0 -ctv q8_0 : 64k real context with a q8_0 KV cache (5.1 GB VRAM). Deliberately larger than
#                                 the 48k OpenCode is told about: llama-server rejects any request where
#                                 prompt + max_tokens > n_ctx, so OpenCode's compaction requests need room
#                                 above the limit at which it compacts. ./start.sh -c 32768 for 4.4 GB.
# ---- settings from server.json (written by the TUI's f3 dialog; the values here are the fallback) -------
#   model                         the GGUF to load unless a path is given as the first argument
#   context, kv, parallel, extra  the flags explained above (CLI flags still override them)
MODEL_DEFAULT=""; CTX=65536; KV=q8_0; NP=1; EXTRA=()
if [ -f "$DOJO/server.json" ]; then
  eval "$(python3 - "$DOJO/server.json" <<'PYEOF'
import json, shlex, sys
try:
    c = json.load(open(sys.argv[1]))
    model = c.get("model")
    model = model.strip() if isinstance(model, str) else ""
    ctx = int(c.get("context", 65536)); kv = str(c.get("kv", "q8_0")); np = int(c.get("parallel", 1))
    if not 1024 <= ctx <= 262144: ctx = 65536
    if kv not in ("f16", "bf16", "q8_0", "q4_0", "q5_0", "q5_1"): kv = "q8_0"
    if not 1 <= np <= 8: np = 1
    extra = [str(a) for a in (c.get("extra") or []) if isinstance(a, str)][:16]
    print(f"MODEL_DEFAULT={shlex.quote(model)}; CTX={ctx}; KV={kv}; NP={np}; EXTRA=(" + " ".join(shlex.quote(a) for a in extra) + ")")
except Exception:
    pass
PYEOF
)"
fi

# ---- which model: the first argument, else "model" in server.json, else the only GGUF under models/ -----
abs() { case "$1" in /*) printf '%s\n' "$1" ;; *) printf '%s\n' "$DOJO/$1" ;; esac; }   # server.json paths are relative to this folder
MODEL=""
if [ $# -gt 0 ] && [ -f "$1" ]; then MODEL="$1"; shift                 # first arg = a GGUF path
elif [ $# -gt 0 ] && [ "${1#-}" = "$1" ]; then                                 # not a flag, not a file: a typo
  echo "model not found: $1" >&2; echo "download one with ./gguf-get.sh <hf-repo> <file>" >&2; exit 1
fi
if [ -z "$MODEL" ] && [ -n "$MODEL_DEFAULT" ]; then
  if [ -f "$(abs "$MODEL_DEFAULT")" ]; then MODEL="$(abs "$MODEL_DEFAULT")"
  else echo "note: \"model\" in server.json not found: $MODEL_DEFAULT" >&2; fi
fi
if [ -z "$MODEL" ]; then
  mapfile -t available < <(find "$GGUF_DIR" -type f -name '*.gguf' -printf '%P\n' 2>/dev/null | sort)
  if [ ${#available[@]} -eq 1 ]; then MODEL="$GGUF_DIR/${available[0]}"      # only one GGUF here: that one
  elif [ ${#available[@]} -gt 1 ]; then
    echo "several GGUFs under models/ - say which one (or set \"model\" in server.json):" >&2
    printf '    %s\n' "${available[@]/#/models/}" >&2
    echo "    ./start.sh models/<repo>/<file>.gguf" >&2; exit 1
  else
    echo "no GGUF under models/ - download one, e.g." >&2
    echo "    ./gguf-get.sh unsloth/Qwen3.5-4B-GGUF Qwen3.5-4B-Q6_K.gguf" >&2
    echo "(more suggestions in README.md)" >&2; exit 1
  fi
fi

# English: in no-think mode Qwen3.5 answers in the user's language regardless of the system prompt, so for
# Qwen3.5-family GGUFs use chats/qwen35-english.jinja, which appends an English note to the last user turn.
ENGLISH_ARGS=()
if [ "${ENGLISH:-1}" = 1 ] && head -c 4096 "$MODEL" | grep -qa 'qwen35'; then
  ENGLISH_ARGS=(--chat-template-file "$DOJO/chats/qwen35-english.jinja" --chat-template-kwargs '{"english_only":true}')
fi

CMD=(llama-server -m "$MODEL" --alias "$(basename "$MODEL" .gguf)" --host 127.0.0.1 --port "$PORT"
     -ngl all -fa on -c "$CTX" -ctk "$KV" -ctv "$KV" -np "$NP" --reasoning off ${EXTRA[@]+"${EXTRA[@]}"} ${ENGLISH_ARGS[@]+"${ENGLISH_ARGS[@]}"} "$@")

# ---- pre-flight --------------------------------------------------------------------------------
prev=""; for a in "$@"; do case "$a" in --port=*) PORT="${a#--port=}";; --port) PORT="__next__";; *) [ "$PORT" = "__next__" ] && PORT="$a";; esac; done
running="$(dojo_llama_pids | tr '\n' ' ')"
if [ -n "$running" ]; then
  if curl -sf --max-time 2 -o /dev/null "http://127.0.0.1:$PORT/health"; then
    echo "already running (pid $running) - API http://127.0.0.1:$PORT/v1 - run ./stop.sh first to restart"; exit 0
  fi
  echo "a server from this folder is already running (pid $running) but not answering on port $PORT - run ./stop.sh first" >&2
  exit 1
fi
rm -f "$PIDFILE"
if ss -ltn 2>/dev/null | grep -q ":$PORT "; then echo "port $PORT is already in use - try: PORT=8086 ./start.sh" >&2; exit 1; fi
# the GPU may be shared (e.g. another engine using ~3 GB of the 8 GB) - say so up front
OTHER_APPS="$(nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader 2>/dev/null)"
if [ -n "$OTHER_APPS" ]; then echo "note: GPU already in use by other processes:"; echo "$OTHER_APPS" | sed 's/^/    /'; fi
# GPU memory before we start, so stop.sh can prove that what this server used was released
BASE_VRAM="$(dojo_vram_used)"; echo "$BASE_VRAM" > "$RUN/baseline-vram"

# ---- foreground --------------------------------------------------------------------------------
if [ "$FOREGROUND" = 1 ]; then
  echo "foreground mode - Ctrl-C stops.  API http://127.0.0.1:$PORT/v1   web http://127.0.0.1:$PORT"
  exec "${CMD[@]}"
fi

# ---- background ---------------------------------------------------------------------------------
LOG_FROM=$(( $(wc -l < "$LOG" 2>/dev/null || echo 0) + 1 ))        # failure output shows only this run's lines
echo "starting (log: $LOG) ..."
# own session (setsid) so nothing in the terminal can signal it; the process writes its own PID
setsid nohup bash -c 'echo $$ > "$1"; shift; exec "$@"' _ "$PIDFILE" "${CMD[@]}" >> "$LOG" 2>&1 < /dev/null &

for i in $(seq 1 50); do [ -s "$PIDFILE" ] && break; sleep 0.1; done
PID="$(cat "$PIDFILE" 2>/dev/null)"; echo "pid $PID, loading $(basename "$MODEL") ..."
for ((i = 0; i < TIMEOUT; i++)); do
  if curl -sf --max-time 2 -o /dev/null "http://127.0.0.1:$PORT/health"; then
    MODEL_ID="$(curl -s --max-time 5 "http://127.0.0.1:$PORT/v1/models" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)"
    NOW="$(dojo_vram_used)"
    echo "ready: model $MODEL_ID"
    echo "  API  http://127.0.0.1:$PORT/v1   OpenAI-compatible: chat/completions, streaming, tools, json_schema"
    echo "  web  http://127.0.0.1:$PORT"
    [ -n "$NOW" ] && echo "  GPU  ${NOW} MiB in use (+$((NOW - BASE_VRAM)) MiB for this server)"
    echo "  stop ./stop.sh"
    exit 0
  fi
  if ! dojo_alive "$PID"; then
    lines="$(tail -n +"$LOG_FROM" "$LOG" 2>/dev/null)"
    echo "server exited during startup - its log lines:" >&2; echo "$lines" | grep -vE '^\s*$' | tail -n 8 >&2
    if echo "$lines" | grep -qi 'out of memory'; then
      echo "hint: the GPU ran out of memory. Free VRAM now: $(dojo_vram_used) MiB used of $(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | tr -d ' ') MiB." >&2
      [ -n "$OTHER_APPS" ] && { echo "      other processes on the GPU:" >&2; echo "$OTHER_APPS" | sed 's/^/        /' >&2; }
      echo "      stop them, or start with a smaller footprint: ./start.sh -c 16384 -ctk q8_0 -ctv q8_0" >&2
    fi
    rm -f "$PIDFILE" "$RUN/baseline-vram"; exit 1
  fi
  sleep 1
done
echo "not ready after ${TIMEOUT}s - still loading? check $LOG (./stop.sh to give up)" >&2
exit 1
