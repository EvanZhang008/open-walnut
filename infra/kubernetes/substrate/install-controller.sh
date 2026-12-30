#!/bin/bash
# Install the pod controller for Substrate in the current kubectl context
# (docs/reference/kubernetes-pods.md). Run deploy.sh first.
#
#   CONTROLLER_IMAGE=<registry>/<image> LINK_IMAGE=<registry>/walnut-host:<tag> TEMPLATE=task-1 \
#   INVITE='<link from Settings > Remote Hosts > Add a machine>' \
#   TOKEN_SHA256=<of the leader's token> infra/kubernetes/substrate/install-controller.sh
#
# Safe to run again; INVITE is needed the first time only. The Substrate install must list
# spiffe://cluster.local/ns/walnut-pods/sa/pod-controller in ingressAllowedSPIFFEIDs.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; NS=walnut-pods
: "${CONTROLLER_IMAGE:?}" "${LINK_IMAGE:?}" "${TEMPLATE:?}" "${TOKEN_SHA256:?}"
export CONTROLLER_IMAGE LINK_IMAGE TOKEN_SHA256 LINK_NAME="${LINK_NAME:-k8s-pods-substrate}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
if [ -n "${CONTROLLER_JS:-}" ]; then cp "$CONTROLLER_JS" "$TMP/controller.mjs"; else (cd "$HERE/../../.." && bun build src/pods/main.ts --target node --outfile "$TMP/controller.mjs" >/dev/null); fi
sed "s#\"TEMPLATE\"#\"$TEMPLATE\"#" "${CONFIG:-$HERE/config.json}" > "$TMP/config.json"
CONFIG_SUM="$(cat "$TMP/controller.mjs" "$TMP/config.json" | sha256sum | cut -c1-16)"; export CONFIG_SUM

# What it may do in Substrate: the actors of its atespace, and reading which workers shut down.
policy() { # <scope args...> -- <role>
  local role="${*: -1}"; local scope=("${@:1:$#-1}")
  local member="user:system:serviceaccount:$NS:pod-controller"
  local now; now="$(kubectl ate get access-policy "${scope[@]}" -o json 2>/dev/null || true)"
  if [ -z "$now" ]; then
    printf '{"metadata":{"name":"default"},"bindings":[{"role":"%s","members":["%s"]}]}' "$role" "$member" | kubectl ate create access-policy "${scope[@]}" -f -
  elif ! grep -q "$member" <<< "$now"; then
    jq --arg r "$role" --arg m "$member" '(if type=="array" then .[0] else . end) | .bindings = ((.bindings // []) + [{role:$r,members:[$m]}])' <<< "$now" | kubectl ate update access-policy "${scope[@]}" -f -
  fi
}
policy -a walnut-tasks editor
policy --global viewer

kubectl create namespace $NS --dry-run=client -o yaml | kubectl apply -f -
kubectl -n $NS create configmap pod-controller-app --from-file="$TMP/controller.mjs" --dry-run=client -o yaml | kubectl apply -f -
kubectl -n $NS create configmap pod-controller-config --from-file="$TMP/config.json" --dry-run=client -o yaml | kubectl apply -f -
if [ -n "${INVITE:-}" ]; then
  printf %s "$INVITE" > "$TMP/invite"
  kubectl -n $NS create secret generic walnut-join --from-file=invite="$TMP/invite" --dry-run=client -o yaml | kubectl apply -f -
fi
envsubst '$CONTROLLER_IMAGE $LINK_IMAGE $TOKEN_SHA256 $LINK_NAME $CONFIG_SUM' < "$HERE/controller.yaml" | kubectl apply -f -
kubectl -n $NS rollout status deploy/pod-controller --timeout=300s
