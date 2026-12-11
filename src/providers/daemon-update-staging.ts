/**
 * Where a daemon update stages on the host: one private dir under /tmp per try (its
 * executable, the detached runner's script and record), and one per payload for its
 * upload chunks (daemon-service-update.ts chunkDirCommand), which outlives a dropped link.
 */
export const STAGING_PREFIX = '/tmp/open-walnut-update.'

/** A staging dir's path, as every command that touches one checks it first. */
export const STAGING = /^\/tmp\/open-walnut-update\.[a-zA-Z0-9]+$/

/** Makes one try's private staging dir; prints its path. */
export const MKTEMP_STAGING = `umask 077; mktemp -d ${STAGING_PREFIX}XXXXXXXXXX`

/**
 * The new daemon did not get onto the host, or the update stopped before its runner was started
 * there: the installed service and the running daemon are untouched. Every step of an update
 * before the launch throws it (tests/providers/daemon-update-prelaunch-ratchet.test.ts), so a link
 * that drops at any of them is a postponement (stageCutByLink), never an "update failed".
 */
export class DaemonUpdateStageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DaemonUpdateStageError'
  }
}
