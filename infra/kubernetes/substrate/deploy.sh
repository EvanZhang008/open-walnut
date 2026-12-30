#!/bin/bash
# Put the worker pool, a task template and the actors' network rules on a Substrate install
# (docs/reference/kubernetes-pods.md), in the current kubectl context.
#
#   ACTOR_IMAGE=<registry>/<image>@sha256:... TEMPLATE=task-1 infra/kubernetes/substrate/deploy.sh
#
# One task to a worker, one worker to a machine of 4 CPUs and 16 GB (nodes.yaml; WORKER_MEMORY and
# ACTOR_MEMORY_BYTES change the size). The pod controller sets how many workers there are. Safe to run
# again. Substrate never changes a template: a new image or size needs a new TEMPLATE name.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${ACTOR_IMAGE:?}" "${TEMPLATE:?}"
# As many as now, and at least one: a template's first snapshot is made on it.
now="$(kubectl -n walnut-tasks get workerpool tasks -o jsonpath='{.spec.replicas}' 2>/dev/null || true)"
export ACTOR_IMAGE TEMPLATE WORKERS=$(( ${now:-0} > 0 ? ${now:-0} : 1 )) WORKER_MEMORY="${WORKER_MEMORY:-12800Mi}" ACTOR_MEMORY_BYTES="${ACTOR_MEMORY_BYTES:-13153337344}"
fill() { envsubst '$ACTOR_IMAGE $TEMPLATE $WORKERS $WORKER_MEMORY $ACTOR_MEMORY_BYTES' < "$HERE/$1"; }
fill pool.yaml | kubectl apply -f -
kubectl -n walnut-tasks rollout status deploy/tasks --timeout=900s
kubectl ate get atespace walnut-tasks >/dev/null 2>&1 || kubectl ate create atespace walnut-tasks
if ! kubectl ate get actor-template "$TEMPLATE" -a walnut-tasks >/dev/null 2>&1; then
  fill template.yaml | kubectl ate create actor-template -f -
fi
kubectl ate get actor-templates -a walnut-tasks
