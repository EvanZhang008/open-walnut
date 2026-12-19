# The one image every net-sim machine runs (the leader, the follower host, the relay box):
# Node 22 and the tools that shape and read a network (tc, ip, iptables, ping, ss).
# Bun is copied in from the build context (netsim.sh stages the bun it was given), so the
# image builds with no download of its own beyond Debian's packages.
# The user matches the uid that owns the run dir on the box, so every file a machine
# writes stays the caller's and `netsim.sh down` can remove it.
FROM public.ecr.aws/docker/library/node:22-bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8
RUN apt-get update && apt-get install -y --no-install-recommends \
      iproute2 iptables iputils-ping procps psmisc ca-certificates curl git jq python3 lsof \
    && rm -rf /var/lib/apt/lists/*
COPY bun /usr/local/bin/bun
ARG UID=1000
ARG GID=1000
RUN (getent group "$GID" >/dev/null || groupadd -g "$GID" sim) \
    && (getent passwd "$UID" >/dev/null && userdel -r "$(getent passwd "$UID" | cut -d: -f1)" || true) \
    && useradd -m -u "$UID" -g "$GID" -s /bin/bash sim \
    && mkdir -p /sim && chown "$UID:$GID" /sim
USER sim
WORKDIR /sim
