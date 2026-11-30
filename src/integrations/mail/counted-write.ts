/**
 * How the mail plugin's writes to the person's accounts are counted (the experiment
 * plugin_backend_on_host): on a host replica that runs it for its leader, each one is a counted send
 * (core/plugins/outward-send.ts withOutwardSend), keyed by the action that asked for it, so a handover
 * never makes one twice. The sync door check (assertOutwardDoor) stays for every other server, and
 * the mail's own send keeps its idempotency key as its op id (sends.ts). On a leader that never placed
 * the plugin elsewhere, withOutwardSend runs the write as it is.
 */
import type { OutwardSendOptions } from '../../core/plugins/outward-send.js'

/** A flag, a move, a folder or an invite answer: counted under the door of its kind, its end read from its result. */
export const MAIL_WRITE_SEND: OutwardSendOptions<unknown> = { pluginId: 'mail', kind: 'mail-write', outcomeBy: 'result' }

/** An unsubscribe rung: a request to the sender's server, or a mail. */
export const MAIL_UNSUBSCRIBE_SEND: OutwardSendOptions<unknown> = { pluginId: 'mail', kind: 'mail-unsubscribe', outcomeBy: 'result' }
