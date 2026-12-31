#!/bin/bash
# Let the cluster make and give back machines for Substrate's workers, with Karpenter
# (docs/reference/kubernetes-pods.md). Safe to run again.
#
#   CLUSTER_NAME=... AWS_REGION=... infra/kubernetes/substrate/install-nodes.sh
#
# Makes, from Karpenter's own template: a role for the machines and one for Karpenter, which may
# start and end only machines of this cluster. Needs the aws CLI, eksctl, helm, kubectl, envsubst.
set -euo pipefail
: "${CLUSTER_NAME:?}" "${AWS_REGION:?}"
HERE="$(cd "$(dirname "$0")" && pwd)"; V="${KARPENTER_VERSION:-1.16.0}"; NS=kube-system
export AWS_REGION AWS_DEFAULT_REGION="$AWS_REGION" CLUSTER_NAME MAX_WORKER_CPUS="${MAX_WORKER_CPUS:-840}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
describe() { aws eks describe-cluster --name "$CLUSTER_NAME" --query "cluster.$1" --output text; }
want="$(describe endpoint)"; have="$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')"
[ "$(tr A-Z a-z <<< "$want")" = "$(tr A-Z a-z <<< "$have")" ] || { echo "kubectl points at $have, not at $CLUSTER_NAME ($want)"; exit 1; }
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"

curl -fsSL -o "$TMP/cfn.yaml" "https://raw.githubusercontent.com/aws/karpenter-provider-aws/v$V/website/content/en/docs/getting-started/getting-started-with-karpenter/cloudformation.yaml"
aws cloudformation deploy --stack-name "Karpenter-$CLUSTER_NAME" --template-file "$TMP/cfn.yaml" \
  --capabilities CAPABILITY_NAMED_IAM --parameter-overrides "ClusterName=$CLUSTER_NAME" --no-fail-on-empty-changeset
if [ -z "$(eksctl get podidentityassociation --cluster "$CLUSTER_NAME" --namespace $NS --service-account-name karpenter -o json 2>/dev/null | jq -r '.[]?.RoleARN // .[]?.roleARN // empty')" ]; then
  policies="$(aws cloudformation describe-stack-resources --stack-name "Karpenter-$CLUSTER_NAME" --query "StackResources[?ResourceType=='AWS::IAM::ManagedPolicy'].PhysicalResourceId" --output text | tr '\t' ',')"
  eksctl create podidentityassociation --cluster "$CLUSTER_NAME" --namespace $NS --service-account-name karpenter \
    --role-name "$CLUSTER_NAME-karpenter" --permission-policy-arns "$policies"
fi
mapped="$(eksctl get iamidentitymapping --cluster "$CLUSTER_NAME" 2>/dev/null || true)"
grep -q "KarpenterNodeRole-$CLUSTER_NAME" <<<"$mapped" || \
  eksctl create iamidentitymapping --cluster "$CLUSTER_NAME" --arn "arn:aws:iam::$ACCOUNT:role/KarpenterNodeRole-$CLUSTER_NAME" \
    --username 'system:node:{{EC2PrivateDNSName}}' --group system:bootstrappers --group system:nodes

helm upgrade --install karpenter oci://public.ecr.aws/karpenter/karpenter --version "$V" --namespace $NS \
  --set "settings.clusterName=$CLUSTER_NAME" --set "settings.interruptionQueue=$CLUSTER_NAME" --set replicas=1 \
  --set controller.resources.requests.cpu=100m --set controller.resources.requests.memory=512Mi --set controller.resources.limits.memory=1Gi --wait

# The cluster's own subnets, or SUBNETS="subnet-... subnet-..." for more room and more zones. Only the
# public ones where there are any: a cluster without NAT (cluster.yaml) has private ones nothing gets out of.
subnets="${SUBNETS:-$(describe resourcesVpcConfig.subnetIds)}"
public="$(aws ec2 describe-subnets --subnet-ids $subnets --query 'Subnets[?MapPublicIpOnLaunch].SubnetId' --output text)"
SUBNET_TERMS="[$(tr '\t' '\n' <<< "${public:-$subnets}" | sed 's/.*/{id: &}/' | paste -sd,)]"
SECURITY_GROUP="$(describe resourcesVpcConfig.clusterSecurityGroupId)"
export SUBNET_TERMS SECURITY_GROUP
envsubst '$CLUSTER_NAME $SUBNET_TERMS $SECURITY_GROUP $MAX_WORKER_CPUS' < "$HERE/nodes.yaml" | kubectl apply -f -
kubectl wait --for=condition=Ready ec2nodeclass/substrate-workers nodepool/substrate-workers --timeout=120s
