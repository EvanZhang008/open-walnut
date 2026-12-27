/**
 * What a host's one Walnut service loads before it asks the running one to let go (server.ts, right before
 * handoverBeforeLock): the process manager's runtime and the modules of the follower's boot, evaluated while the
 * old one still serves. From "go" on the host takes no commands until this process's runtime serves, and a
 * module loaded then is time every command waits. Loads only: nothing here opens, writes or starts anything.
 */
export async function preloadForHandover(): Promise<void> {
  // A module that does not load says so at its own import in the boot.
  await Promise.allSettled([
    import('../../providers/in-process-daemon.js').then((m) => m.preloadRuntimeModule()),
    import('../../providers/local-daemon.js'),
    import('../../core/instance-lock.js'), import('../../core/deploy-switch.js'), import('../local-daemon-lane.js'),
    import('../../replica/leader-door.js'), import('../../replica/auth.js'), import('../../replica/front.js'), import('../../host-server/env.js'),
    import('../../replica/backend-leader-client.js'), import('../../replica/local-calls.js'), import('../../replica/notes-source.js'),
    import('../../replica/host-copy-reads.js'), import('../../replica/attachment-source.js'), import('../../replica/backend-door.js'),
    import('../ws/handler.js'), import('../serve-launcher-beat.js'),
  ])
}
