/**
 * The name every self-call of an op carries for the server's request log (lib/caller-name.ts):
 * which Walnut program the op runs for, and the op. Log only: nothing reads it to decide.
 *
 * The kind, the first that says it:
 *   - a plugin's call (`callerPluginId`): `plugin:<id>`;
 *   - a hook's call: an op a hook calls takes `hook` (the hook event) or `hook_input` (its input),
 *     and only Walnut's own hooks pass either (tests/core/caller-name-guard.test.ts): `hook:<event>`;
 *   - the call's own `callerName` (the gateway relay: a check, a CLI or MCP server on that host);
 *   - the surface that prints the answer to an agent (`forAgent`: `cli`, `mcp`);
 *   - this process's own name (setProcessCaller at its entry: the CLI, the MCP server, the server).
 * The automation label of a CLI call with no session (`sender`, cli-sender.ts) is its detail.
 */
import { callerHeaders, isCallerKind, processCallerKind, type CallerKind } from '../lib/caller-name.js'

export interface OpCallerNameInput {
  callerName?: CallerKind
  callerNameDetail?: string
  callerPluginId?: string
  forAgent?: string
  sender?: string
}

export function opCallerHeaders(op: string, args: unknown, options: OpCallerNameInput, pluginId?: string): Record<string, string> {
  const a = args && typeof args === 'object' ? args as Record<string, unknown> : {}
  const hookEvent = typeof a.hook === 'string' ? a.hook : undefined
  const fromHook = hookEvent !== undefined || (a.hook_input !== undefined && a.hook_input !== null)
  const printed = options.forAgent
  const surface = isCallerKind(printed) ? printed : undefined
  const kind: CallerKind | undefined = (pluginId ? 'plugin' : undefined)
    ?? (fromHook ? 'hook' : undefined)
    ?? options.callerName
    ?? surface
    ?? processCallerKind()
  if (!kind) return callerHeaders({ op })
  const detail = kind === 'plugin' ? pluginId
    : kind === 'hook' ? hookEvent
      : kind === options.callerName ? options.callerNameDetail ?? options.sender
        : options.sender
  return callerHeaders({ kind, ...(detail ? { detail } : {}), op })
}
