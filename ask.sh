#!/usr/bin/env bash
# One-shot question to a running server (start it with ./start.sh). Prints the answer only.
#
#   ./ask.sh "Explain KV caches in two sentences"
#   ./ask.sh -t "..."   also print the model's <think> reasoning
#   ./ask.sh -n "..."   skip thinking entirely (faster; chat_template_kwargs enable_thinking=false)
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"

SHOW_THINK=0; NO_THINK=0
while getopts "tnh" opt; do
  case $opt in
    t) SHOW_THINK=1 ;;
    n) NO_THINK=1 ;;
    *) echo "usage: ask.sh [-t] [-n] \"your question\"" >&2; exit 1 ;;
  esac
done
shift $((OPTIND-1))
[ $# -gt 0 ] || { echo "usage: ask.sh [-t] [-n] \"your question\"" >&2; exit 1; }

# The venv is optional (it only adds the `hf` CLI): ask.sh needs nothing beyond a Python 3 with its standard library.
PYTHON="$DOJO/.venv/bin/python"; [ -x "$PYTHON" ] || PYTHON=python3
"$PYTHON" - "$SHOW_THINK" "$NO_THINK" "$PORT" "$*" <<'EOF'
import json, sys, urllib.request
show_think, no_think, port, question = sys.argv[1] == "1", sys.argv[2] == "1", sys.argv[3], sys.argv[4]
body = {
    "model": "local",
    # English is asked for with a system prompt; for Qwen3.5 the server-side template (start.sh, ENGLISH=1) is what
    # actually enforces it, since Qwen picks its reply language from the prompt.
    "messages": [
        {"role": "system", "content": "You are a helpful assistant. Always reply in English."},
        {"role": "user", "content": question},
    ],
    "temperature": 0.7, "max_tokens": 8192, "stream": False,   # thinking traces can be long
}
body["chat_template_kwargs"] = {"enable_thinking": not no_think}   # the server defaults to no thinking
req = urllib.request.Request(f"http://127.0.0.1:{port}/v1/chat/completions",
                             data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
try:
    resp = json.load(urllib.request.urlopen(req, timeout=1800))
except urllib.error.HTTPError as e:
    sys.exit(f"HTTP {e.code}: {e.read().decode()[:300]}")
except urllib.error.URLError as e:
    sys.exit(f"cannot reach server on port {port} - is ./start.sh running? ({e.reason})")
msg = resp["choices"][0]["message"]
if show_think and msg.get("reasoning_content"):
    print("<think>\n" + msg["reasoning_content"].strip() + "\n</think>\n")
print(msg.get("content", "").strip())
t = resp.get("timings") or {}
if t.get("predicted_n"):
    th = f", {t['predicted_ms']/1000:.1f}s thinking" if msg.get("reasoning_content") else ""
    print(f"[{t['predicted_n']} tokens{th}, {t['predicted_per_second']:.1f} tok/s decode, "
          f"prompt {t['prompt_n']} tok @ {t['prompt_per_second']:.0f} tok/s]", file=sys.stderr)
EOF
