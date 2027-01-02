# Substrate's gVisor worker v1.1.0 with one later change of its own, which no release has yet
# (https://github.com/agent-substrate/substrate/pull/4194). For a save v1.1.0 moves the program that writes
# it into a cgroup of its own, limited to the memory the task leaves unused, file cache counted as used. In a
# trial of a task of 600,000 small files and 150 programs that was 208 MB where the save needed 1.7 GB: it
# stood still, and a later try ended the task. With the change each of 10 saves took a minute or two.
# More memory for the worker only puts it off. Once a release has the change, give deploy.sh its image and delete this file.
#   docker buildx imagetools create -t <registry>/walnut-substrate-release:v1.1.0 ghcr.io/agent-substrate/substrate/ateworker-gvisor:v1.1.0
#   docker buildx build -f worker.Dockerfile --platform linux/amd64 --build-arg RELEASE=<registry>/walnut-substrate-release:v1.1.0 \
#     -t <registry>/walnut-substrate-worker:v1.1.0-4194 --push .
# It prints the image's digest, which deploy.sh takes.
ARG RELEASE=walnut-substrate-release:v1.1.0
FROM public.ecr.aws/docker/library/golang:1.27-bookworm AS worker
ARG SUBSTRATE_VERSION=v1.1.0 CHANGE=ffe4780b9cbadc99dd179205f541c5ae32caef2e
# `theirs`: the one conflict is in a comment. The changed package's tests say whether the two fit; the one
# skipped mounts a folder, which a build may not.
RUN git clone -q --filter=blob:none --branch "${SUBSTRATE_VERSION}" https://github.com/agent-substrate/substrate /src \
 && cd /src && git fetch -q origin "${CHANGE}" \
 && git -c user.name=build -c user.email=build@localhost cherry-pick -X theirs "${CHANGE}" \
 && export CGO_ENABLED=0 && go test -skip DetachesMounts ./cmd/ateworker-gvisor/ \
 && go build -trimpath -o /ateworker-gvisor ./cmd/ateworker-gvisor

FROM ${RELEASE}
COPY --from=worker --chmod=755 /ateworker-gvisor /ko-app/ateworker-gvisor
