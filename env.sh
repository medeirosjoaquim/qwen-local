# Source this before using anything here:   source ./env.sh
# Everything (binaries, models, caches, logs) stays inside this folder - nothing is installed system-wide.
_dojo="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export DOJO="$_dojo"; unset _dojo

# llama.cpp: one prebuilt build per folder under llama.cpp/<name>/ (README, "2. Get llama.cpp"):
#   cuda-<version>/   NVIDIA GPU, fastest
#   vulkan/           any GPU (AMD, Intel, NVIDIA) - the fallback
#   cpu/              no GPU
# LLAMA_BACKEND=<name> picks one for this shell (e.g. LLAMA_BACKEND=vulkan ./start.sh). By default the newest
# cuda-* folder is used, then vulkan, then cpu. The chosen folder is $LLAMA_HOME.
_cands=()
[ -n "${LLAMA_BACKEND:-}" ] && _cands+=("$LLAMA_BACKEND")
mapfile -t _c < <(find "$DOJO/llama.cpp" -maxdepth 1 -type d -name 'cuda-*' -printf '%f\n' 2>/dev/null | sort -rV)
_cands+=(${_c[@]+"${_c[@]}"} vulkan cpu)
LLAMA_HOME=""
for _n in "${_cands[@]}"; do
  [ -x "$DOJO/llama.cpp/$_n/llama-server" ] && { LLAMA_HOME="$DOJO/llama.cpp/$_n"; break; }
done
unset _cands _c _n
[ -n "$LLAMA_HOME" ] || echo "warning: no llama.cpp build under $DOJO/llama.cpp - see README.md, 'Get llama.cpp'" >&2
export LLAMA_HOME
# the CUDA build ships libcudart/libcublas next to the binaries and needs them on the loader path
[ -n "$LLAMA_HOME" ] && export LD_LIBRARY_PATH="$LLAMA_HOME${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export PATH="${LLAMA_HOME:+$LLAMA_HOME:}$PATH"      # llama-server, llama-cli, llama-bench, ...

# Caches that would otherwise land in ~/.cache/huggingface, ~/.cache/llama.cpp and ~/.nv
export HF_HOME="$DOJO/hf"
export HF_HUB_CACHE="$DOJO/hf/hub"
export LLAMA_CACHE="$DOJO/hf/llama.cpp"  # used by llama-server -hf / --cache-type etc.
export CUDA_CACHE_PATH="$DOJO/hf/cuda-jit"
# HF's xet CDN times out on slow links; plain resumable HTTP is more reliable (see gguf-get.sh)
export HF_HUB_DISABLE_XET=1

export GGUF_DIR="$DOJO/models"          # one sub-folder per HF repo
export PORT="${PORT:-8085}"             # 8080 is a common default and often taken

# --- helpers used by start.sh / stop.sh ----------------------------------------------------
# PIDs of llama-server processes running from THIS folder's binaries (other installs are never touched)
dojo_llama_pids() {
  local p exe
  for p in $(pgrep -x llama-server 2>/dev/null); do
    exe="$(readlink "/proc/$p/exe" 2>/dev/null)"
    case "$exe" in "$DOJO"/llama.cpp/*) echo "$p" ;; esac
  done
}
# GPU memory in use (MiB, first GPU) or empty if nvidia-smi is unavailable
dojo_vram_used() { nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits 2>/dev/null | head -1 | tr -d ' '; }
# alive PID (a zombie counts as dead)
dojo_alive() { kill -0 "$1" 2>/dev/null && [ "$(ps -o stat= -p "$1" 2>/dev/null)" != Z* ]; }
