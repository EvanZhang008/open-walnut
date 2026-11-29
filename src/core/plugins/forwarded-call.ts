/**
 * A plugin call the leader forwarded to this machine (replica/backend-door.ts: a placed plugin's
 * route or op, the experiment plugin_backend_on_host). It runs for the leader's caller under the
 * origin the leader forwarded, so the plugin's own checks answer as they would on the leader. But
 * `__local__` there means the person at the leader's machine, not at this one: an op the plugin
 * calls from inside such a call (walnut.ops.call, server-api.ts) acts for someone off this machine,
 * so it never gets this machine's local powers (review round 2, item 1). Work the call leaves
 * running keeps the mark; the failure is a refusal, never a leak.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

const forwarded = new AsyncLocalStorage<true>()

/** Run `fn` as a call the leader forwarded to this machine. */
export function asForwardedCall<T>(fn: () => T): T {
  return forwarded.run(true, fn)
}

/** Whether the running code serves a call the leader forwarded to this machine. */
export function inForwardedCall(): boolean {
  return forwarded.getStore() === true
}
