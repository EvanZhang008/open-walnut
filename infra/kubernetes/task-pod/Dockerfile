# A task pod: a Walnut host of its own for one coding task (docs/reference/kubernetes-pods.md).
#
# The host image (../Dockerfile) with the tools a coding task needs, root through sudo inside
# the pod, and a seed: what a new home is filled with once, so a pod's first start copies
# files instead of downloading them. Build it with ./build.sh, which prepares the seed.
#
# BASE is the host image, built from ../ first (build.sh does it).
ARG BASE=walnut-host:latest
FROM public.ecr.aws/docker/library/node:22-bookworm-slim AS node

# The repositories to seed: build.sh gives them as the build context of this name, which stands in for this stage.
FROM scratch AS seed

FROM ${BASE}
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bc build-essential file ffmpeg fonts-liberation fonts-noto-cjk fonts-noto-color-emoji \
      lsof psmisc python3-pil python3-pip python3-venv rsync sqlite3 sudo zstd \
 && rm -rf /var/lib/apt/lists/*

# The task may change its own machine: the pod is its boundary, and it is thrown away.
RUN printf 'walnut ALL=(ALL) NOPASSWD:ALL\n' > /etc/sudoers.d/walnut && chmod 0440 /etc/sudoers.d/walnut

# Node sizes its heap to a quarter of the pod, which a type check outgrows. A session's own
# NODE_OPTIONS replaces any the image sets, so the `node` on the path adds the size to it.
COPY --from=node /usr/local/bin/node /usr/local/node/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
COPY --chmod=755 node.sh /usr/local/bin/node
RUN mkdir -p /usr/local/node/etc && echo 'prefix=/usr/local' > /usr/local/node/etc/npmrc
RUN ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

ARG BUN_VERSION=1.4.4
RUN curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local/bun bash -s "bun-v${BUN_VERSION}" \
 && ln -sf /usr/local/bun/bin/bun /usr/local/bin/bun && ln -sf /usr/local/bun/bin/bun /usr/local/bin/bunx

# The browsers and their libraries, outside the home so every pod shares the layer. build.sh passes the
# version the seeded repository uses: another version's browsers are not found by its tests.
ARG PLAYWRIGHT_VERSION=1.58.2
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN npx -y "playwright@${PLAYWRIGHT_VERSION}" install --with-deps chromium webkit \
 && chmod -R a+rwX /opt/ms-playwright && rm -rf /var/lib/apt/lists/* /root/.npm

# The seed's home is the user's: Walnut and Claude Code installed there, the repositories
# (build context `seed`, may be empty) checked out in ~/repos with their packages installed.
RUN mkdir -p /opt/walnut-seed/home && chown walnut:walnut /opt/walnut-seed /opt/walnut-seed/home
USER walnut
ENV HOME=/opt/walnut-seed/home
# DAY is the build's date: "latest" is asked again on a new day, not taken from the build cache.
ARG CLAUDE_VERSION=latest
ARG DAY=
RUN curl -fsSL https://claude.ai/install.sh | bash -s "$CLAUDE_VERSION"
# Mounted, not copied: a copy would stay in the image a second time. Git serves another user's
# repository only when told to, here for this step alone.
RUN --mount=type=bind,from=seed,target=/mnt/seed set -e; mkdir -p "$HOME/repos"; \
    export GIT_CONFIG_GLOBAL=/tmp/seed.gitconfig; git config --global safe.directory '*'; \
    for b in /mnt/seed/*.git; do \
      [ -d "$b" ] || continue; n="$(basename "$b" .git)"; d="$HOME/repos/$n"; \
      git clone -q "file://$b" "$d"; cd "$d"; \
      if [ -s "/mnt/seed/$n.origin" ]; then git remote set-url origin "$(cat "/mnt/seed/$n.origin")"; fi; \
      if [ -f bun.lock ]; then bun install --frozen-lockfile; [ ! -f web/bun.lock ] || (cd web && bun install --frozen-lockfile); fi; \
    done; rm -f "$GIT_CONFIG_GLOBAL"
USER root
ENV HOME=/root
# The installers write the seed's own path into links; a new home needs them relative.
RUN find /opt/walnut-seed/home/.local/bin -type l | while read -r l; do t="$(readlink "$l")"; case "$t" in /opt/walnut-seed/home/*) ln -sfn "/home/walnut/${t#/opt/walnut-seed/home/}" "$l"; chown -h walnut:walnut "$l";; esac; done
# Where Playwright looks when no variable names the browsers: Walnut's daemon starts with an
# environment of its own, so a session has none of the image's.
RUN runuser -u walnut -- sh -c 'mkdir -p /opt/walnut-seed/home/.cache && ln -sfn /opt/ms-playwright /opt/walnut-seed/home/.cache/ms-playwright'
