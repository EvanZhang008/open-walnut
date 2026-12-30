# The pod controller's image on Substrate: node, and Substrate's own CLI, which the driver
# (src/pods/substrate-driver.ts) runs. The program itself comes from a config map.
#   docker build -f controller.Dockerfile -t <registry>/walnut-pods-substrate:v1.1.0 .
FROM public.ecr.aws/docker/library/golang:1.27-bookworm AS cli
ARG SUBSTRATE_VERSION=v1.1.0
RUN git clone -q --depth 1 --branch "${SUBSTRATE_VERSION}" https://github.com/agent-substrate/substrate /src \
 && cd /src && CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /kubectl-ate ./cmd/kubectl-ate

FROM public.ecr.aws/docker/library/node:24-bookworm-slim
COPY --from=cli /kubectl-ate /usr/local/bin/kubectl-ate
USER 1000
