#!/usr/bin/env bash
# Give new pods Substrate's own gVisor (release 20261207.3) with gvisor.patch. In the current kubectl context.
#
#   AWS_REGION=... BUCKET=<from setup-aws.sh> infra/kubernetes/substrate/gvisor.sh
#
# Without the patch a snapshot taken while a program in a network namespace of its own (`unshare -n`, a
# sandbox with no network) holds an open TCP connection can never be woken from: gVisor counts that
# connection, restores the network of the first namespace only, and waits for it for ever. With it the
# connection is broken after a wake, and everything else goes on.
#
# A pod stays on the gVisor its snapshot was taken with, so the old version stays enabled, and only a new
# template (deploy.sh, then `template` in config.json) starts pods on this one. Run again, it changes nothing:
# pods have snapshots of a version, so its file is never another one. A changed patch needs a new NAME.
# Needs docker, git, make, jq, zstd and the aws CLI; the build takes about 15 minutes.
set -euo pipefail
: "${AWS_REGION:?}" "${BUCKET:?}"
HERE="$(cd "$(dirname "$0")" && pwd)"
NAME=v9-netns RELEASE=release-20261207.3
now="$(kubectl get sandboxconfig gvisor-default -o json)"
if jq -e --arg n "$NAME" 'any(.spec.versions[]; .name == $n)' <<< "$now" >/dev/null; then echo "$NAME is there already, and stays as it is"; exit 0; fi
# One folder for each patch: a build of another is never taken for this one.
WORK="${WORK:-$HOME/.cache/walnut-substrate}/gvisor-$(cat "$HERE/gvisor.patch" <(echo "$RELEASE") | sha256sum | cut -c1-12)"
mkdir -p "$WORK"
if ! [ -s "$WORK/gvisor.tar.zstd" ]; then
  rm -rf "$WORK/src"
  git clone -q --depth 1 --branch "$RELEASE" https://github.com/google/gvisor "$WORK/src"
  git -C "$WORK/src" apply "$HERE/gvisor.patch"
  make -C "$WORK/src" release-tarball DESTINATION="$WORK/out" BAZEL_OPTIONS="--repo_env=GOPROXY=https://proxy.golang.org|direct"
  bzip2 -dc "$WORK/out/gvisor.tar.bz2" | zstd -q -10 -o "$WORK/part.zstd" && mv "$WORK/part.zstd" "$WORK/gvisor.tar.zstd"
fi
sum="$(sha256sum "$WORK/gvisor.tar.zstd" | cut -d' ' -f1)"; url="s3://$BUCKET/runtimes/$NAME-${sum:0:16}.tar.zstd"
aws s3 cp --only-show-errors --region "$AWS_REGION" "$WORK/gvisor.tar.zstd" "$url"
jq --arg n "$NAME" --arg url "$url" --arg sum "$sum" '{spec: {defaultVersion: $n, versions: (.spec.versions + [{name: $n, state: "Enabled", assets: {amd64: {gvisor: {url: $url, sha256: $sum}}}}])}}' <<< "$now" \
  | kubectl patch sandboxconfig gvisor-default --type merge --patch-file /dev/stdin
