# A task pod's image (../task-pod) as an Agent Substrate actor.
#   docker buildx build --build-arg BASE=<registry>/walnut-task-pod:<tag> \
#     --output type=image,name=<registry>/<image>,push=true,compression=zstd,force-compression=true,oci-mediatypes=true .
# (a builder of the docker-container driver; plain `docker build` works too, and its gzip unpacks slower).
# With no BASE it is the image ../task-pod builds on this machine, never one of a public registry.
ARG BASE=walnut-task-pod:latest
FROM ${BASE} AS task
# An actor over its memory is killed whole and goes back to its last snapshot, so node stops first.
# Keep it well under ACTOR_MEMORY_BYTES in deploy.sh.
ARG NODE_HEAP_MB=8192
RUN sed -i "s/--max-old-space-size=[0-9]*/--max-old-space-size=${NODE_HEAP_MB}/" /usr/local/bin/node
RUN touch /opt/walnut-seed/home/.walnut-seeded && chown walnut:walnut /opt/walnut-seed/home/.walnut-seeded
# A task installs its packages into its own copy, from the package manager's cache in the home. What is
# installed in the image's checkout is never read, and it is half of all the files a new machine makes.
RUN find /opt/walnut-seed/home/repos -name node_modules -type d -prune -exec rm -rf {} +
COPY walnut-actor.py /usr/local/bin/walnut-actor
RUN chmod 0755 /usr/local/bin/walnut-actor

# The home is part of an actor's root filesystem, and each snapshot holds what differs from the
# image. So the seed is the home here, and it is in the image once. Eight layers of one size: a new
# machine unpacks four at once, each on one core, and a pod that opens on it waits for the last.
FROM ${BASE} AS split
COPY split-layers.py /tmp/split-layers.py
RUN --mount=type=bind,from=task,target=/src python3 /tmp/split-layers.py /src /out 8 /opt/walnut-seed/home /home/walnut

FROM scratch
COPY --from=split /out/0/ /
COPY --from=split /out/1/ /
COPY --from=split /out/2/ /
COPY --from=split /out/3/ /
COPY --from=split /out/4/ /
COPY --from=split /out/5/ /
COPY --from=split /out/6/ /
COPY --from=split /out/7/ /
# What ../Dockerfile and ../task-pod/Dockerfile set: `scratch` has none of it.
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8 PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright HOME=/root
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/walnut-actor"]
