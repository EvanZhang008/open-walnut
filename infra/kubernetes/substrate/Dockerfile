# A task pod's image (../task-pod) as an Agent Substrate actor.
#   docker build --build-arg BASE=<registry>/walnut-task-pod:<tag> -t <registry>/<image> .
# With no BASE it is the image ../task-pod builds on this machine, never one of a public registry.
ARG BASE=walnut-task-pod:latest
FROM ${BASE} AS task
FROM ${BASE}
# The home is part of an actor's root filesystem, and each snapshot holds what differs from the
# image. So the seed is in the home here: copied at the first start, it would be in every one.
COPY --from=task --chown=walnut:walnut /opt/walnut-seed/home/ /home/walnut/
RUN touch /home/walnut/.walnut-seeded && chown walnut:walnut /home/walnut/.walnut-seeded
# An actor over its memory is killed whole and goes back to its last snapshot, so node stops first.
# Keep it well under ACTOR_MEMORY_BYTES in deploy.sh.
ARG NODE_HEAP_MB=3072
RUN sed -i "s/--max-old-space-size=[0-9]*/--max-old-space-size=${NODE_HEAP_MB}/" /usr/local/bin/node
COPY walnut-actor.py /usr/local/bin/walnut-actor
RUN chmod 0755 /usr/local/bin/walnut-actor
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/walnut-actor"]
