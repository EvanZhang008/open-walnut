#!/bin/bash
# Install the pod controller in the current kubectl context (docs/reference/kubernetes-pods.md).
#
#   TASK_IMAGE=<registry>/walnut-task-pod:<tag> LINK_IMAGE=<registry>/walnut-host:<tag> \
#   INVITE='<link from Settings > Remote Hosts > Add a machine>' \
#   TOKEN_SHA256=<of the leader's token> infra/kubernetes/pods/install.sh
#
# Runs again safely: the link's home is kept, the program, config and objects
# are brought up to this checkout's. INVITE is needed the first time only. CONFIG names another
# config.json (caps, prices, disk size). KUBECTL may carry a context: "kubectl --context x".
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../../.." && pwd)"
K="${KUBECTL:-kubectl}"; NS=walnut-pods
: "${TASK_IMAGE:?}" "${LINK_IMAGE:?}" "${TOKEN_SHA256:?}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
if [ -n "${CONTROLLER_JS:-}" ]; then cp "$CONTROLLER_JS" "$TMP/controller.mjs"; else (cd "$ROOT" && bun build src/pods/main.ts --target node --outfile "$TMP/controller.mjs" >/dev/null); fi
sed "s#TASK_IMAGE#$TASK_IMAGE#" "${CONFIG:-$HERE/config.json}" > "$TMP/config.json"
$K get crd sandboxes.agents.x-k8s.io >/dev/null || { echo "Install agent-sandbox first: https://github.com/kubernetes-sigs/agent-sandbox/releases"; exit 1; }
$K apply -f "$HERE/tasks.yaml"
$K create namespace $NS --dry-run=client -o yaml | $K apply -f -
$K -n $NS create configmap pod-controller-app --from-file="$TMP/controller.mjs" --dry-run=client -o yaml | $K apply -f -
$K -n $NS create configmap pod-controller-config --from-file="$TMP/config.json" --dry-run=client -o yaml | $K apply -f -
if [ -n "${INVITE:-}" ]; then
  printf %s "$INVITE" > "$TMP/invite"
  $K -n $NS create secret generic walnut-join --from-file=invite="$TMP/invite" --dry-run=client -o yaml | $K apply -f -
fi
SUM="$(cat "$TMP/controller.mjs" "$TMP/config.json" | sha256sum | cut -c1-16)"
sed -e "s#LINK_IMAGE#$LINK_IMAGE#" -e "s#TOKEN_SHA256\"#$TOKEN_SHA256\"#" -e "s#LINK_NAME#${LINK_NAME:-k8s-pods}#" -e "s#karpenter.sh/do-not-disrupt: \"true\"#&\n        openwalnut.dev/config: \"$SUM\"#" "$HERE/controller.yaml" | $K apply -f -
$K -n $NS rollout status deploy/pod-controller --timeout=300s
