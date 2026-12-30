#!/usr/bin/env bash
# The AWS side of Substrate on EKS: a private bucket for snapshots and one for the copies of
# conversations and unlanded work (config.json `save`), one role per service account, limited to its
# bucket (atelet may also pull the one Walnut image), and their Pod Identity associations.
# Safe to run again.
set -euo pipefail
# CLUSTER_NAME=... AWS_REGION=... ACTOR_REPO=<ECR repository of the actor image> setup-aws.sh
: "${CLUSTER_NAME:?}" "${AWS_REGION:?}" "${ACTOR_REPO:?}"
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
BUCKET="${BUCKET:-${CLUSTER_NAME}-snapshots-${ACCOUNT}}"
SAVE_BUCKET="${SAVE_BUCKET:-${CLUSTER_NAME}-copies-${ACCOUNT}}"

bucket() { # <name> <more lifecycle rules, each with a comma before it>
  if ! aws s3api head-bucket --bucket "$1" 2>/dev/null; then
    # us-east-1 is the one region that takes no location.
    where=(); [ "$AWS_REGION" = us-east-1 ] || where=(--create-bucket-configuration "LocationConstraint=$AWS_REGION")
    aws s3api create-bucket --bucket "$1" --region "$AWS_REGION" ${where[@]+"${where[@]}"} >/dev/null
  fi
  aws s3api put-public-access-block --bucket "$1" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  aws s3api put-bucket-encryption --bucket "$1" --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
  aws s3api put-bucket-lifecycle-configuration --bucket "$1" --lifecycle-configuration '{"Rules":[{"ID":"abort-incomplete-mpu","Status":"Enabled","Filter":{"Prefix":""},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":2}}'"$2"']}'
}

role() { # <namespace> <service account> <policy statements>
  local role="${CLUSTER_NAME}-$2"
  aws iam get-role --role-name "$role" >/dev/null 2>&1 || aws iam create-role --role-name "$role" --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"pods.eks.amazonaws.com"},"Action":["sts:AssumeRole","sts:TagSession"]}]}' >/dev/null
  aws iam put-role-policy --role-name "$role" --policy-name substrate --policy-document '{"Version":"2012-10-17","Statement":['"$3"']}'
  if [ "$(aws eks list-pod-identity-associations --cluster-name "$CLUSTER_NAME" --region "$AWS_REGION" --namespace "$1" --service-account "$2" --query 'length(associations)')" = 0 ]; then
    for i in 1 2 3 4 5 6; do
      aws eks create-pod-identity-association --cluster-name "$CLUSTER_NAME" --region "$AWS_REGION" --namespace "$1" --service-account "$2" --role-arn "arn:aws:iam::$ACCOUNT:role/$role" >/dev/null && break
      [ $i = 6 ] && exit 1; sleep 15
    done
  fi
  echo "$1/$2 -> $role"
}

bucket "$BUCKET" ''
# Only the newest copy is read; the older ones stay some days, so a bad one can be put back by hand.
bucket "$SAVE_BUCKET" ',{"ID":"old-copies","Status":"Enabled","Filter":{"Prefix":""},"Expiration":{"Days":180},"NoncurrentVersionExpiration":{"NoncurrentDays":7}}'
aws s3api put-bucket-versioning --bucket "$SAVE_BUCKET" --versioning-configuration Status=Enabled

S3='{"Effect":"Allow","Action":["s3:ListBucket","s3:GetBucketLocation","s3:ListBucketMultipartUploads"],"Resource":"arn:aws:s3:::'$BUCKET'"},{"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject","s3:AbortMultipartUpload","s3:ListMultipartUploadParts"],"Resource":"arn:aws:s3:::'$BUCKET'/*"}'
ECR='{"Effect":"Allow","Action":"ecr:GetAuthorizationToken","Resource":"*"},{"Effect":"Allow","Action":["ecr:BatchGetImage","ecr:GetDownloadUrlForLayer","ecr:BatchCheckLayerAvailability"],"Resource":"arn:aws:ecr:'$AWS_REGION:$ACCOUNT':repository/'$ACTOR_REPO'"}'
role ate-system atelet "$S3,$ECR"
role ate-system ate-api-server "$S3"
role walnut-pods pod-controller '{"Effect":"Allow","Action":["s3:GetObject","s3:PutObject"],"Resource":"arn:aws:s3:::'$SAVE_BUCKET'/pods/*"}'
echo "BUCKET=$BUCKET SAVE_BUCKET=$SAVE_BUCKET"
