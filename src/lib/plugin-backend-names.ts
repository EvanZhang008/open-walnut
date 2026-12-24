/**
 * The names both ends of a placed plugin backend share (the experiment plugin_backend_on_host): the
 * stream purpose of its two channels and the paths on each. No imports: the daemon connection and
 * the host replica load it with the experiment off, and it carries no plugin code.
 *
 *   leader ── h.openStream('follower', PLUGIN_BACKEND_PURPOSE) ──► the replica's leader door
 *            /api/plugins/<id>/*      the plugin's own routes, as a browser asked them of the leader
 *            BACKEND_OPS_PATH         the plugin's agent tools (its ops) with their input schemas
 *            BACKEND_OP_PATH          one call of one of them
 *   replica ── link.openStream('primary', PLUGIN_BACKEND_PURPOSE) ──► the leader's backend door
 *            BACKEND_LEADER_PREFIX<route>   what the plugin writes to Walnut, and each outward send's
 *                                           begin and report against the leader's write permission
 */

export const PLUGIN_BACKEND_PURPOSE = 'plugin-backend'

/** On the replica's leader door: the op catalogue of one placed plugin. */
export const BACKEND_OPS_PATH = '/host-api/plugin-backend/ops'
/** On the replica's leader door: one op call of one placed plugin. */
export const BACKEND_OP_PATH = '/host-api/plugin-backend/op'

/** On the leader's backend door (backend-leader-door.ts): every route starts so. */
export const BACKEND_LEADER_PREFIX = '/plugin-backend/'
/** On the same door, for no plugin: what a host's service asks about its own sessions (core/sessions/leader-prompt-door.ts). */
export const HOST_CURRENT_PROMPT_ASK = 'host/current-prompt'
/** The same, whether a task of its sessions that its copies do not hold is still open (core/sessions/task-standing.ts). */
export const HOST_TASK_OPEN_ASK = 'host/task-open'
/** The same, whether the conversation of a session it runs, or copies, may be copied (core/sessions/copy-scope.ts). */
export const HOST_COPY_SCOPE_ASK = 'host/copy-scope'

/**
 * The op id of one outward send of a placed plugin, as both ends and the write permission know it:
 * the plugin's id first, so a send is never counted under another plugin's name, then the send id
 * the plugin gave it (a stable key of one logical send: a Walnut task id, a message key).
 */
const PLUGIN_SEND_PREFIX = 'plugin-backend:'
/** The longest send id a plugin names (an id, not a payload). */
export const PLUGIN_SEND_ID_MAX = 200

export function pluginSendOpId(pluginId: string, sendId: string): string {
  // A mail's send counts under its own op id (`mail:<idempotency key>`, mail/sends.ts) on every machine,
  // so the machine that sent it and the one that runs the plugin next count one op, never two.
  if (pluginId === MAIL_PLUGIN && sendId.startsWith(MAIL_OP_PREFIX)) return sendId
  return `${PLUGIN_SEND_PREFIX}${pluginId}:${sendId}`
}

const MAIL_PLUGIN = 'mail'
const MAIL_OP_PREFIX = 'mail:'

/** A send id the permit takes: non-empty, bounded, printable. Why not, or null. */
export function pluginSendIdProblem(sendId: unknown): string | null {
  if (typeof sendId !== 'string' || sendId.length === 0) return 'it has no send id'
  if (sendId.length > PLUGIN_SEND_ID_MAX) return `its send id is longer than ${PLUGIN_SEND_ID_MAX} characters`
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(sendId)) return 'its send id holds a control character'
  return null
}

/** The plugin and send id inside an op id made by pluginSendOpId, or null for any other op id. */
export function parsePluginSendOpId(opId: string): { pluginId: string; sendId: string } | null {
  if (opId.startsWith(MAIL_OP_PREFIX) && opId.length > MAIL_OP_PREFIX.length) return { pluginId: MAIL_PLUGIN, sendId: opId }
  if (!opId.startsWith(PLUGIN_SEND_PREFIX)) return null
  const rest = opId.slice(PLUGIN_SEND_PREFIX.length)
  const at = rest.indexOf(':')
  if (at <= 0 || at === rest.length - 1) return null
  return { pluginId: rest.slice(0, at), sendId: rest.slice(at + 1) }
}

/**
 * The lease of an installed plugin that runs on another machine (nothing counts what it sends, so it
 * never runs on two machines at once). The machine that runs it stops it by itself once it has not
 * heard from the leader for this long (its own monotonic and wall clocks, whichever shows more). The
 * leader, once that machine's report is gone, waits this long plus the slack (the machine's check
 * runs every 10 s, a load or an unload gets at most BACKEND_STEP_MS, and a margin) on its own clock, then runs the plugin here;
 * never counted from before its own last write to that machine (LEADER_LINK_CLOSE_MS). One constant for both sides.
 */
export const INSTALLED_PLUGIN_LEASE_MS = 60_000

/** How often a machine's plugin module checks its lease (replica/plugin-backends.ts). */
export const LEASE_CHECK_TICK_MS = 10_000

/** A load or an unload of a machine's plugins that takes longer is given up (the lease check is never held by one). */
export const BACKEND_STEP_MS = 20_000

/** What stays between the machine's worst-case stop and the leader's earliest takeover. */
export const LEASE_MARGIN_MS = 15_000

/**
 * The latest a machine's installed plugin stops after the leader's last word reached it: the lease counts from that
 * word (replica/leader-lease.ts `heardAt`, not from the look that still found the leader inside the quiet window), its
 * check comes every tick, and an unload takes at most one step.
 */
export const REPLICA_STOP_WORST_MS = INSTALLED_PLUGIN_LEASE_MS + LEASE_CHECK_TICK_MS + BACKEND_STEP_MS

/** What the leader waits beyond the lease before it runs the plugin itself: the machine's tick and unload, and the margin. */
export const INSTALLED_PLUGIN_LEASE_SLACK_MS = LEASE_CHECK_TICK_MS + BACKEND_STEP_MS + LEASE_MARGIN_MS

/**
 * The latest the leader's session link to a machine that stopped answering is down: its ping loop closes a link after
 * three ticks of 15 s with no pong and no byte (daemon-connection.ts startPing), so 45 to 60 s. While that link is up and
 * its polls get no answer, the machine may still hear the leader (only the way back is cut), so the leader's wait (the
 * lease and the slack) counts from that close (backend-handover-gate.ts, its link floor). Two cases close it later, so
 * the words say "about": while this leader still sends a lot on that path (busySending) the misses wait until 45 s after
 * it last heard anything (CROSS_LINK_BUSY_MAX_MS), up to 90 s in all; a cut of only the way there keeps the link up until
 * the machine's daemon drops it after eight silent beats of 15 s (120 to 135 s).
 */
export const LEADER_LINK_CLOSE_MS = 60_000

/**
 * A plugin the lease stopped waits this long after the leader is heard again, for the leader's current spec to arrive:
 * only with a leader that cannot be asked (an older build answers the placement ask with no such route).
 */
export const RELINK_SETTLE_MS = 15_000

/**
 * On the leader's backend door: whether the leader places one plugin on the asking machine now (`{pluginId}` gives
 * `{ok, placed}`). A machine whose lease stopped a plugin starts it again only on a yes asked after the leader was heard
 * again (replica/plugin-backends.ts), and the leader counts the ask as that machine heard (backend-handover-gate.ts).
 */
export const BACKEND_PLACEMENT_ASK = 'placement/ask'

/** How often a machine asks again while a plugin the lease stopped is still named in its spec and the leader did not say yes. */
export const PLACEMENT_ASK_EVERY_MS = 15_000
