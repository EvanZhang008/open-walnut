#!/bin/bash
# Put the worker pool, a task template and the actors' network rules on a Substrate install
# (docs/reference/kubernetes-pods.md), in the current kubectl context.
#
#   WORKER_IMAGE=<of worker.Dockerfile>@sha256:... ACTOR_IMAGE=<registry>/<image>@sha256:... TEMPLATE=task-1 \
#   infra/kubernetes/substrate/deploy.sh
#
# One task to a worker, one worker to a machine of 4 CPUs and 16 GB (nodes.yaml; WORKER_MEMORY and
# ACTOR_MEMORY_BYTES change the size). The pod controller sets how many workers there are. Safe to run
# again. Substrate never changes a template: a new image or size needs a new TEMPLATE name.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${WORKER_IMAGE:?build worker.Dockerfile, which says why}" "${ACTOR_IMAGE:?}" "${TEMPLATE:?}"
[[ "$WORKER_IMAGE" == *@sha256:* ]] || { echo "name WORKER_IMAGE by its digest: a tag pushed again replaces no worker" >&2; exit 1; }
# As many as now, and at least one: a template's first snapshot is made on it.
now="$(kubectl -n walnut-tasks get workerpool tasks -o jsonpath='{.spec.replicas}' 2>/dev/null || true)"
export WORKER_IMAGE ACTOR_IMAGE TEMPLATE WORKERS=$(( ${now:-0} > 0 ? ${now:-0} : 1 )) WORKER_MEMORY="${WORKER_MEMORY:-12800Mi}" ACTOR_MEMORY_BYTES="${ACTOR_MEMORY_BYTES:-13153337344}"
fill() { envsubst '$WORKER_IMAGE $ACTOR_IMAGE $TEMPLATE $WORKERS $WORKER_MEMORY $ACTOR_MEMORY_BYTES' < "$HERE/$1"; }
fill pool.yaml | kubectl apply -f -
# A new worker image replaces the workers one by one. A task on one of them has 30 minutes, and moves to
# another worker with its next save (config.json `saveEveryMinutes`). Substrate writes the deployment a moment later.
for _ in $(seq 60); do
  [ "$(kubectl -n walnut-tasks get deploy tasks -o jsonpath='{.spec.template.spec.containers[0].image}' 2>/dev/null)" = "$WORKER_IMAGE" ] && break; sleep 2
done
kubectl -n walnut-tasks rollout status deploy/tasks --timeout="${ROLLOUT_TIMEOUT:-45m}"
kubectl ate get atespace walnut-tasks >/dev/null 2>&1 || kubectl ate create atespace walnut-tasks
if ! kubectl ate get actor-template "$TEMPLATE" -a walnut-tasks >/dev/null 2>&1; then
  fill template.yaml | kubectl ate create actor-template -f -
fi
kubectl ate get actor-templates -a walnut-tasks
