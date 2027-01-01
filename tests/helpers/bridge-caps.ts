/**
 * What a daemon's bridge hello tells the cloud companion it does (daemon-standalone.ts BRIDGE_CAPABILITIES), named here on
 * purpose: a companion acts on each of these words, so a new one is a promise someone made, never a side effect.
 * caller-proof-v1 is said where the trusted hello says it too (under bun where libc loads), so it is not in the list.
 * Read by tests/providers/bridge-caps-named.test.ts (the source's list) and tests/integration/bridge-stream-twins.test.ts
 * (a real daemon's hello).
 */
export const BRIDGE_CAPS = [
  'bridge-stream-v1',
  // The send and permission relays.
  'send-dedupe-v1', 'send-lost-line-v1', 'session-permission-v1',
  // The feature-node relay, the live-draft flag of the speech relay, the Follow up's box.
  'feature-relay-v1', 'stt-preview-v1', 'thread-box-v1',
  // A person's interrupt and queue change of a session whose host the companion leads.
  'leader-control-v2',
  // The messages that wait in a session there, read while the companion leads it.
  'leader-waiting-v1',
  // The companion's "ask again" for an approval the leader keeps, passed through.
  'ask-again-v1',
  // A message the companion routes may start a session stopped on the host; a task's session started there,
  // a task of the primary's own too, and a start only checked.
  'leader-deliver-start-v1', 'leader-start-v1', 'leader-start-primary-v1',
  // The sessions of tasks a machine the companion leads started by itself, told to that companion.
  'leader-host-sessions-v1',
  'engine-direct-v1',
]
