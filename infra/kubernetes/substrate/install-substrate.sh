#!/usr/bin/env bash
# Install Agent Substrate v1.1.0 on an EKS cluster (docs/reference/kubernetes-pods.md), from its
# release images. Run setup-aws.sh first. Safe to run again.
#
#   CLUSTER_NAME=... AWS_REGION=... BUCKET=<from setup-aws.sh> infra/kubernetes/substrate/install-substrate.sh
#
# eks.patch makes its manifests fit EKS and one small machine: S3, the machine's own ECR
# credential provider, one replica each, and a 10 GB database disk where it asks for 500 GB.
# Needs go, git, kubectl and the aws CLI. Its two programs land in $WORK/bin: put that on PATH,
# deploy.sh and install-controller.sh call `kubectl ate`.
set -euo pipefail
: "${CLUSTER_NAME:?}" "${AWS_REGION:?}" "${BUCKET:?}"
want="$(aws eks describe-cluster --name "$CLUSTER_NAME" --region "$AWS_REGION" --query cluster.endpoint --output text)"
have="$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')"
[ "$(tr A-Z a-z <<< "$want")" = "$(tr A-Z a-z <<< "$have")" ] || { echo "kubectl points at $have, not at $CLUSTER_NAME ($want)"; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="${WORK:-$HOME/.cache/walnut-substrate}"
mkdir -p "$WORK/bin"
[ -d "$WORK/src" ] || git clone -q --depth 1 --branch v1.1.0 https://github.com/agent-substrate/substrate "$WORK/src"
cd "$WORK/src"
git checkout -q -- manifests
sed "s/us-east-1/$AWS_REGION/" "$HERE/eks.patch" | git apply
kubectl annotate storageclass gp2 storageclass.kubernetes.io/is-default-class- --overwrite 2>/dev/null || true
kubectl apply -f - <<'Y'
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: gp3
  annotations: {storageclass.kubernetes.io/is-default-class: "true"}
provisioner: ebs.csi.aws.com
volumeBindingMode: WaitForFirstConsumer
parameters: {type: gp3, encrypted: "true"}
Y
ISSUER=$(aws eks describe-cluster --name "$CLUSTER_NAME" --region "$AWS_REGION" --query cluster.identity.oidc.issuer --output text)
cat > "$WORK/install.yaml" <<Y
apiVersion: install.ate.dev/v1alpha1
kind: SubstrateInstall
namespace: ate-system
context: $(kubectl config current-context)
rolloutTimeout: 8m0s
atenet:
  dataplane: envoy
  egress:
    # No secret is injected into a task's traffic: it signs in with what it has.
    credentialProvider: '{"enabled":false}'
ingressAllowedSPIFFEIDs: spiffe://cluster.local/ns/walnut-pods/sa/pod-controller
sandboxClasses: gvisor
images:
  repo: ghcr.io/agent-substrate/substrate
  tag: v1.1.0
storage:
  bucketName: $BUCKET
  snapshotLocation: s3://$BUCKET/snapshots/
  transferGSAName: unused-on-s3
gcp:
  projectID: unused-on-s3
ateapi:
  expectedJWTIssuer: $ISSUER
  postgres:
    storageClass: gp3
Y
[ -x "$WORK/bin"/ate-setup ] || go build -o "$WORK/bin"/ate-setup ./cmd/ate-setup
[ -x "$WORK/bin"/kubectl-ate ] || go build -o "$WORK/bin"/kubectl-ate ./cmd/kubectl-ate
# The install puts the release's own list of gVisor versions in place. What was added to it (gvisor.sh) goes back at
# once: a pod whose version is not listed wakes without its programs. So run this while no task is at work.
had="$(kubectl get sandboxconfig gvisor-default -o json 2>/dev/null || true)"
"$WORK/bin"/ate-setup deploy ate-system --config "$WORK/install.yaml"
if [ -n "$had" ]; then
  kubectl get sandboxconfig gvisor-default -o json | jq --argjson had "$had" '.spec.versions as $new
    | {spec: {defaultVersion: $had.spec.defaultVersion, versions: ($new + [$had.spec.versions[] | select(.name as $n | all($new[]; .name != $n))])}}' \
    | kubectl patch sandboxconfig gvisor-default --type merge --patch-file /dev/stdin
fi
