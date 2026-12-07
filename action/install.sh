#!/usr/bin/env bash
set -euo pipefail

cd "$MOCKREEL_ACTION_PATH"
# GIFs, posters, and codecs unavailable in Chrome use the system ffmpeg.
if ! command -v ffmpeg >/dev/null; then
  if ! command -v sudo >/dev/null || ! command -v apt-get >/dev/null; then
    echo "Mockreel needs ffmpeg. Install it and add it to PATH." >&2
    exit 1
  fi
  sudo apt-get update
  sudo apt-get install -y --no-install-recommends ffmpeg
fi

# Keep Vite's platform binaries and skip the optional ffmpeg download.
npm ci --include=dev --include=optional --ignore-scripts --no-audit --no-fund --cache "$MOCKREEL_NPM_CACHE"
npm run build
