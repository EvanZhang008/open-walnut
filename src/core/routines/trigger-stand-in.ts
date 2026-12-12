/**
 * Whether a test stands in for the daemon pool now (trigger-daemon.ts setTriggerDaemonLookupForTest).
 * While it does, no real daemon is armed with this server's triggers (daemon-connection.ts
 * pushTriggersOnce). A leaf module with no imports, so the connection reads it synchronously: an
 * `await import()` of trigger-daemon.ts in the push put a module load ahead of every push after
 * it, and a reconnect's first pushes no longer went out in the link's first moment
 * (2026-12-12, tests/providers/daemon-connection-reconnect-burst.test.ts). Production never sets it.
 */
let standIn = false;

/** Called by setTriggerDaemonLookupForTest only. */
export function setTriggerStandIn(on: boolean): void {
  standIn = on;
}

export function triggerDaemonStandIn(): boolean {
  return standIn;
}
