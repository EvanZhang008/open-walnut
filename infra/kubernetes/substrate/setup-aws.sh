#!/usr/bin/env bash
# The AWS side of Substrate on EKS: a private snapshot bucket, one role per service account
# (both limited to that bucket; atelet may also pull the one Walnut image), and their
# Pod Identity associations. Safe to run again.
set -euo pipefail
# CLUSTER_NAME=... AWS_REGION=... ACTOR_REPO=<ECR repository of the actor image> setup-aws.sh
: "${CLUSTER_NAME:?}" "${AWS_REGION:?}" "${ACTOR_REPO:?}"
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
BUCKET="${BUCKET:-${CLUSTER_NAME}-snapshots-${ACCOUNT}}"
if ! aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  # us-east-1 is the one region that takes no location.
  where=(); [ "$AWS_REGION" = us-east-1 ] || where=(--create-bucket-configuration "LocationConstraint=$AWS_REGION")
  aws s3api create-bucket --bucket "$BUCKET" --region "$AWS_REGION" ${where[@]+"${where[@]}"} >/dev/null
fi
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --lifecycle-configuration '{"Rules":[{"ID":"abort-incomplete-mpu","Status":"Enabled","Filter":{"Prefix":""},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":2}}]}'
S3='{"Effect":"Allow","Action":["s3:ListBucket","s3:GetBucketLocation","s3:ListBucketMultipartUploads"],"Resource":"arn:aws:s3:::'$BUCKET'"},{"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject","s3:AbortMultipartUpload","s3:ListMultipartUploadParts"],"Resource":"arn:aws:s3:::'$BUCKET'/*"}'
ECR='{"Effect":"Allow","Action":"ecr:GetAuthorizationToken","Resource":"*"},{"Effect":"Allow","Action":["ecr:BatchGetImage","ecr:GetDownloadUrlForLayer","ecr:BatchCheckLayerAvailability"],"Resource":"arn:aws:ecr:'$AWS_REGION:$ACCOUNT':repository/'$ACTOR_REPO'"}'
for sa in atelet ate-api-server; do
  role="${CLUSTER_NAME}-${sa}"
  stmts="$S3"; [ "$sa" = atelet ] && stmts="$S3,$ECR"
  aws iam get-role --role-name "$role" >/dev/null 2>&1 || aws iam create-role --role-name "$role" --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"pods.eks.amazonaws.com"},"Action":["sts:AssumeRole","sts:TagSession"]}]}' >/dev/null
  aws iam put-role-policy --role-name "$role" --policy-name substrate --policy-document '{"Version":"2012-10-17","Statement":['"$stmts"']}'
  if [ "$(aws eks list-pod-identity-associations --cluster-name "$CLUSTER_NAME" --region "$AWS_REGION" --namespace ate-system --service-account "$sa" --query 'length(associations)')" = 0 ]; then
    for i in 1 2 3 4 5 6; do
      aws eks create-pod-identity-association --cluster-name "$CLUSTER_NAME" --region "$AWS_REGION" --namespace ate-system --service-account "$sa" --role-arn "arn:aws:iam::$ACCOUNT:role/$role" >/dev/null && break
      [ $i = 6 ] && exit 1; sleep 15
    done
  fi
  echo "$sa -> $role"
done
echo "BUCKET=$BUCKET"
