#!/usr/bin/env bash
# Stop the server started by ./start.sh and verify that the GPU memory it used is released.
#
# Only llama-server processes whose binary lives under this folder's llama.cpp/ are touched.
# Other GPU processes are left alone and merely reported.
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
RUN="$DOJO/run"; PIDFILE="$RUN/server.pid"; BASEFILE="$RUN/baseline-vram"
gpu_apps() { nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader 2>/dev/null | sed 's/^/    /'; }
any_alive() { local p; for p in "$@"; do dojo_alive "$p" && return 0; done; return 1; }

pids="$(dojo_llama_pids | tr '\n' ' ')"
if [ -z "$pids" ] && [ -s "$PIDFILE" ]; then
  pf="$(cat "$PIDFILE")"
  if dojo_alive "$pf" && [ "$(ps -o comm= -p "$pf" 2>/dev/null)" = llama-server ]; then pids="$pf"   # exe path unreadable
  else echo "not running (stale pid file removed). GPU memory in use: $(dojo_vram_used) MiB, none of it from this server."
       rm -f "$PIDFILE" "$BASEFILE"; exit 0; fi
fi
if [ -z "$pids" ]; then
  now="$(dojo_vram_used)"; echo "not running. GPU memory in use: ${now:-?} MiB, none of it from this server."
  rm -f "$PIDFILE" "$BASEFILE"; exit 0
fi

before="$(dojo_vram_used)"; base="$(cat "$BASEFILE" 2>/dev/null)"
echo "stopping llama-server pid(s): $pids"
mypgid="$(ps -o pgid= -p $$ | tr -d ' ')"
for p in $pids; do
  pgid="$(ps -o pgid= -p "$p" 2>/dev/null | tr -d ' ')"
  if [ -n "$pgid" ] && [ "$pgid" != "$mypgid" ]; then kill -TERM -- "-$pgid" 2>/dev/null; else kill -TERM "$p" 2>/dev/null; fi
done
for ((i = 0; i < 150; i++)); do any_alive $pids || break; sleep 0.2; done     # up to 30 s for a graceful exit
if any_alive $pids; then
  echo "  no exit within 30 s -> SIGKILL"
  for p in $pids; do kill -KILL "$p" 2>/dev/null; done
  for ((i = 0; i < 50; i++)); do any_alive $pids || break; sleep 0.2; done
fi
rm -f "$PIDFILE"
if any_alive $pids; then echo "FAILED: could not terminate pid(s): $pids" >&2; exit 1; fi

# The process is gone, so the driver has already reclaimed its memory; give nvidia-smi a moment to agree.
for ((i = 0; i < 75; i++)); do
  now="$(dojo_vram_used)"; [ -n "$now" ] && [ -n "$base" ] && [ "$now" -le $((base + 64)) ] && break; sleep 0.2
done
now="$(dojo_vram_used)"
echo "stopped. GPU memory: ${before:-?} MiB -> ${now:-?} MiB$([ -n "$base" ] && echo " (baseline before start: $base MiB)")"

if [ -n "$(dojo_llama_pids)" ]; then echo "WARNING: a llama-server from this folder is still running: $(dojo_llama_pids | tr '\n' ' ')" >&2; exit 1; fi
if [ -n "$now" ] && [ -n "$base" ] && [ "$now" -gt $((base + 64)) ]; then
  echo "GPU is above the pre-start baseline - other processes hold the rest:"; gpu_apps; exit 0
fi
echo "all GPU memory used by this server is released."
rm -f "$BASEFILE"
exit 0
