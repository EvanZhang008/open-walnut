#!/bin/bash
# Install the machine that runs the trigger checks of task pods, in the current kubectl context
# (docs/reference/kubernetes-pods.md, "Triggers of a pod that sleeps").
#
#   TASK_IMAGE=<registry>/walnut-task-pod:<tag> \
#   INVITE='<link from Settings > Remote Hosts > Add a machine>' infra/kubernetes/pods/install-checks.sh
#
# Runs again safely: its home is kept. INVITE is needed the first time only, within its 10 minutes.
# CHECKS_NAME is its host alias (checks-box). Set pods.checks_host to it in config.yaml BEFORE it joins:
# it is marked as it joins, so none of the user's data goes there.
# KUBECTL may carry a context: "kubectl --context x".
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
K="${KUBECTL:-kubectl}"; NS=walnut-checks
: "${TASK_IMAGE:?}"
$K create namespace $NS --dry-run=client -o yaml | $K apply -f -
if [ -n "${INVITE:-}" ]; then
  TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
  printf %s "$INVITE" > "$TMP/invite"
  $K -n $NS create secret generic walnut-join --from-file=invite="$TMP/invite" --dry-run=client -o yaml | $K apply -f -
fi
sed -e "s#TASK_IMAGE#$TASK_IMAGE#" -e "s#CHECKS_NAME#${CHECKS_NAME:-checks-box}#" "$HERE/checks.yaml" | $K apply -f -
$K -n $NS rollout status deploy/checks --timeout=600s
