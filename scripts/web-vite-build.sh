#!/usr/bin/env bash
# The web bundle step of `bun run web:build` (package.json), run from the repo root: `vite build` in
# web/, as before. With WALNUT_WEB_PREBUILT=1 (dev-prod.sh sets it for a deploy) it first looks for
# a build another machine made of this exact tree (scripts/lib/web-prebuilt.sh) and takes that
# instead; anything that does not hold builds here as before.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
if [[ "${WALNUT_WEB_PREBUILT:-0}" == "1" ]]; then
  # shellcheck source=lib/web-prebuilt.sh
  . "$root/scripts/lib/web-prebuilt.sh"
  if f=$(walnut_web_prebuilt_find "$root") && walnut_web_prebuilt_take "$f" "$root" "$root/dist/web/static" bun; then
    exit 0
  fi
fi
cd "$root/web"
exec ./node_modules/.bin/vite build
