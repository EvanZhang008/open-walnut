#!/bin/bash
# Build the task pod image (docs/reference/kubernetes-pods.md).
#
#   infra/kubernetes/task-pod/build.sh <image tag> [name=<checkout>[@<ref>]]...
#
# Each checkout named is seeded into the image at that ref (default HEAD): a new pod has it in
# ~/repos/<name>, its packages installed, so a task's working copy there takes seconds.
set -euo pipefail
[ $# -ge 1 ] || { sed -n '2,8p' "$0"; exit 2; }
TAG="$1"; shift
HERE="$(cd "$(dirname "$0")" && pwd)"
SEED="$(mktemp -d "${TMPDIR:-/tmp}/walnut-seed.XXXXXX")"
trap 'rm -rf "$SEED"' EXIT
PW=
for r in "$@"; do
  name="${r%%=*}"; rest="${r#*=}"; dir="${rest%@*}"; ref=HEAD
  case "$rest" in *@*) ref="${rest##*@}" ;; esac
  # A repository holding that commit as main with its last ${DEPTH:-1000} commits, nothing else
  # of the checkout (its other branches stay out of the image).
  git init -q --bare -b main "$SEED/$name.git"
  git -C "$SEED/$name.git" fetch -q --no-tags --depth "${DEPTH:-1000}" "file://$(cd "$dir" && pwd)" "$ref:refs/heads/main"
  url="$(git -C "$dir" config --get remote.origin.url || true)"
  case "$url" in https://*|ssh://*|*@*:*) printf '%s' "$url" > "$SEED/$name.origin" ;; esac
  [ -n "$PW" ] || PW="$(git -C "$SEED/$name.git" show main:bun.lock 2>/dev/null | grep -oE '"playwright-core@[0-9.]+' | head -1 | cut -d@ -f2 || true)"
done
docker build -q -t "$TAG-host" "$HERE/.."
docker build --build-arg "BASE=$TAG-host" ${PW:+--build-arg "PLAYWRIGHT_VERSION=$PW"} --build-context "seed=$SEED" -t "$TAG" "$HERE"
