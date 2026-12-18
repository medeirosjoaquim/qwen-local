#!/usr/bin/env bash
# Resumable GGUF downloader for flaky/slow links.
#
#   ./gguf-get.sh <hf-repo> <file-in-repo> [dest-dir]
#
# Downloads https://huggingface.co/<repo>/resolve/main/<file> into
# models/<repo>/<file> (default) and keeps retrying until the size matches
# Content-Length.  Safe to re-run / Ctrl-C at any time; it resumes.
#
#   ./gguf-get.sh unsloth/Qwen3.5-4B-GGUF Qwen3.5-4B-Q6_K.gguf
#   ./gguf-get.sh Qwen/Qwen3-8B-GGUF Qwen3-8B-Q4_K_M.gguf
# (more suggestions in README.md)
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ $# -ge 2 ] || { echo "usage: gguf-get.sh <hf-repo> <file-in-repo> [dest-dir]    e.g. gguf-get.sh unsloth/Qwen3.5-4B-GGUF Qwen3.5-4B-Q6_K.gguf" >&2; exit 1; }
repo="$1"; file="$2"; dest="${3:-$ROOT/models/$repo}"
mkdir -p "$dest"
url="https://huggingface.co/$repo/resolve/main/$file"
out="$dest/$file"; part="$out.part"   # only renamed to $out once complete
log(){ printf '[gguf-get %s] %s\n' "$(date +%H:%M:%S)" "$*"; }

log "$url"
attempt=0
while :; do
  want="$(curl -sIL -A 'Mozilla/5.0' "$url" | grep -i '^content-length' | tail -1 | tr -dc '0-9')"
  have="$(stat -c%s "$part" 2>/dev/null || echo 0)"
  if [ -n "$want" ] && [ "$have" -eq "$want" ]; then mv -f "$part" "$out"; log "done: $out ($((want/1024/1024)) MiB)"; break; fi
  attempt=$((attempt+1)); log "attempt $attempt: have $((have/1024/1024)) MiB / want $((want/1024/1024)) MiB"
  # --speed-limit/--speed-time: abort if <1 KB/s for 60s so the loop can re-resolve a fresh signed URL
  curl -L -A 'Mozilla/5.0' --http1.1 -C - --retry 20 --retry-all-errors --retry-delay 5 \
       --connect-timeout 30 --speed-limit 1024 --speed-time 60 -sS -o "$part" "$url" || { log "curl exit $?, retrying in 5s"; sleep 5; }
done
