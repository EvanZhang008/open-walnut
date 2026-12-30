#!/bin/bash
# Put the worker pool, a task template and the actors' network rules on a Substrate install
# (docs/reference/kubernetes-pods.md), in the current kubectl context.
#
#   ACTOR_IMAGE=<registry>/<image>@sha256:... TEMPLATE=task-1 infra/kubernetes/substrate/deploy.sh
#
# Safe to run again. Substrate never changes a template: a new image needs a new TEMPLATE name.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${ACTOR_IMAGE:?}" "${TEMPLATE:?}"
export ACTOR_IMAGE TEMPLATE WORKERS="${WORKERS:-1}" WORKER_MEMORY="${WORKER_MEMORY:-4Gi}" \
  WORKER_MEMORY_REQUEST="${WORKER_MEMORY_REQUEST:-3Gi}" ACTOR_MEMORY_BYTES="${ACTOR_MEMORY_BYTES:-3758096384}"
fill() { envsubst '$ACTOR_IMAGE $TEMPLATE $WORKERS $WORKER_MEMORY $WORKER_MEMORY_REQUEST $ACTOR_MEMORY_BYTES' < "$HERE/$1"; }
fill pool.yaml | kubectl apply -f -
kubectl -n walnut-tasks rollout status deploy/tasks --timeout=300s
kubectl ate get atespace walnut-tasks >/dev/null 2>&1 || kubectl ate create atespace walnut-tasks
if ! kubectl ate get actor-template "$TEMPLATE" -a walnut-tasks >/dev/null 2>&1; then
  fill template.yaml | kubectl ate create actor-template -f -
fi
kubectl ate get actor-templates -a walnut-tasks
