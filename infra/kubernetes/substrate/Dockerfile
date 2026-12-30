# A task pod's image (../task-pod) as an Agent Substrate actor.
#   docker build --build-arg BASE=<registry>/walnut-task-pod:<tag> -t <registry>/<image> .
ARG BASE
FROM ${BASE} AS task
FROM ${BASE}
# The home is part of an actor's root filesystem, and each snapshot holds what differs from the
# image. So the seed is in the home here: copied at the first start, it would be in every one.
COPY --from=task --chown=walnut:walnut /opt/walnut-seed/home/ /home/walnut/
RUN touch /home/walnut/.walnut-seeded && chown walnut:walnut /home/walnut/.walnut-seeded
COPY walnut-actor.py /usr/local/bin/walnut-actor
RUN chmod 0755 /usr/local/bin/walnut-actor
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/walnut-actor"]
