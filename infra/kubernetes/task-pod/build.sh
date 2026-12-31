#!/bin/bash
# Build the task pod image (docs/reference/kubernetes-pods.md).
#
#   infra/kubernetes/task-pod/build.sh <image tag> [name=<checkout>[@<ref>]]...
#
# Each checkout named is seeded into the image at that ref (default HEAD): a new pod has it in
# ~/repos/<name>, its packages installed, so a task's working copy there takes seconds. It comes
# with all its history, so a pod lacks only newer commits; DEPTH=<n> keeps the last n, for a huge one.
# CLAUDE_VERSION=<x.y.z> installs that Claude Code instead of the newest.
set -euo pipefail
[ $# -ge 1 ] || { sed -n '2,9p' "$0"; exit 2; }
TAG="$1"; shift
HERE="$(cd "$(dirname "$0")" && pwd)"
SEED="$(mktemp -d "${TMPDIR:-/tmp}/walnut-seed.XXXXXX")"
trap 'rm -rf "$SEED"' EXIT
PW=
for r in "$@"; do
  name="${r%%=*}"; rest="${r#*=}"; dir="${rest%@*}"; ref=HEAD
  case "$rest" in *@*) ref="${rest##*@}" ;; esac
  # A repository holding that commit as main with its history, nothing else of the checkout (its
  # other branches stay out of the image).
  git init -q --bare -b main "$SEED/$name.git"
  git -C "$SEED/$name.git" fetch -q --no-tags --update-shallow ${DEPTH:+--depth "$DEPTH"} "file://$(cd "$dir" && pwd)" "$ref:refs/heads/main"
  # Packed tightly once here: every new pod downloads and copies it (a third less for a long history).
  git -C "$SEED/$name.git" repack -adfq --depth=50 --window=100
  url="$(git -C "$dir" config --get remote.origin.url || true)"
  case "$url" in https://*|ssh://*|*@*:*) printf '%s' "$url" > "$SEED/$name.origin" ;; esac
  [ -n "$PW" ] || PW="$(git -C "$SEED/$name.git" show main:bun.lock 2>/dev/null | grep -oE '"playwright-core@[0-9.]+' | head -1 | cut -d@ -f2 || true)"
done
chmod -R a+rX "$SEED" # the image's own user reads it
docker build -q -t "$TAG-host" "$HERE/.."
docker build --build-arg "BASE=$TAG-host" ${PW:+--build-arg "PLAYWRIGHT_VERSION=$PW"} ${CLAUDE_VERSION:+--build-arg "CLAUDE_VERSION=$CLAUDE_VERSION"} --build-context "seed=$SEED" -t "$TAG" "$HERE"
