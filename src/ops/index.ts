/**
 * Registry entry point — importing this module loads every op module (their
 * defineOp calls run at import time) and re-exports the registry + executor.
 *
 * EVERY surface (MCP server, CLI `tools`, gateway dispatch) imports the
 * registry through here, so "which ops exist" can never differ per surface.
 * Add a new op module? Import it below — that's the whole wiring.
 */

import './tasks.js'
import './core.js'
import './work.js'
import './folders.js'
import './voice.js'
import './boards.js'
import './board-kanban-ops.js'
import './org.js'
import './org-rules.js'
import './org-threads.js'
import './org-thread-parents.js'
import './thread-compact.js'
import './thread-benchmark.js'
import './topics.js'
import './human-inbox.js'
import './triage-rules.js'
import './triggers.js'
import './health.js'
import './health-monitor.js'
import './usage-watch.js'
import './plugin-settings.js'
import './places.js'
import './time.js'
import './mcp.js'
import './transfer.js'
import './host-exec.js'
import './host-reach.js'
import './host-copy.js'
import './host-daemon-update.js'
import './host-bridge-token.js'
import './pods.js'
import './secrets.js'
import './approvals.js'
import './vault.js'
import './locked-notes.js'
import './browser.js'
import './engine-switch.js'
import './subagents.js'
import './task-lifecycle.js'
import './hints.js'
import './task-watch.js'
import './private-tasks.js'
import './feature-nodes.js'
import './router.js'
import './session-op-record.js'
import './link-check.js'
import './reply-language-check.js'
import './task-start-check.js'

export {
  defineOp,
  definePluginOp,
  removePluginOps,
  countOwnerOps,
  listOps,
  listOpEntries,
  getOp,
  getOpOwner,
  opNames,
  opInputJsonSchema,
  type WalnutOp,
  type HttpBinding,
} from './registry.js'
export { jsonSchemaToZodShape, jsonSchemaToZodType } from './schema-to-zod.js'
export { OP_GROUPS, groupOfOp, groupTitle, listedForRole, summarizeGroups, type ListingRole } from './op-groups.js'
export { executeOp, outsideCallerScope, parseOpArgs, resolveApiBase, materializeBinding, CALLER_SID_HEADER, type OpOutcome } from './executor.js'
