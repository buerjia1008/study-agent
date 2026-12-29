#!/bin/sh
# One-command start for macOS and Linux.
set -e
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Please install Node.js 24 first."; exit 1; }
[ -d node_modules/next ] || npm ci
[ -f .next/BUILD_ID ] || npm run build
exec node desktop/launcher.mjs "$@"
