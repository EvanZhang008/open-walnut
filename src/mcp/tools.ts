/**
 * Walnut MCP tools — rendered from the shared operation registry (src/ops/).
 *
 * This module no longer declares any tool of its own: every tool the MCP
 * server advertises is a registry op, executed by the same executor the CLI's
 * `walnut tools call` and the daemon gateway use. One registry, one behavior,
 * three surfaces (docs/plan/unified-cli-mcp.md).
 *
 * Split read vs write is preserved: `--readonly` registers only ops tagged
 * readonly, so a read-only consumer cannot be talked into a write — the write
 * ops are not even advertised.
 */

import { withToolUseId } from '../lib/tool-use-id.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { getOp, getOpOwner, listOps, opNames, resolveApiBase } from '../ops/index.js'
import { executeOpRidingRestart } from '../ops/restart-ride.js'
import { opInputJsonSchema } from '../ops/registry.js'
import { callerInputShape } from '../ops/count-cap.js'
import { groupOfOp, listedForRole, summarizeGroups, type ListingRole, type ToolListing } from '../ops/op-groups.js'
import { inGroup } from '../ops/op-help.js'
import { LOCAL_ORIGIN } from '../lib/caller-origin.js'
import { callIdFor, lostCallLines } from '../lib/op-call-id.js'
import { toolAnswerContent } from '../lib/tool-answer-fit.js'
import { namedOpFailure } from '../providers/tool-call-output.js'
import { noteSessionAnswered, noteSessionFailure } from '../providers/session-no-answer.js'

export { resolveApiBase }

/**
 * Read/write tool name sets — derived from the registry now, kept as exports
 * because tests and callers pin the surface through them. They are taken when
 * this module is imported, so they hold the builtin ops only: an op a plugin
 * registers later (the calendar's) is missing. Call opNames() for the live set.
 */
export const READ_TOOL_NAMES: readonly string[] = opNames({ readonly: true })
export const WRITE_TOOL_NAMES: readonly string[] = opNames({ readonly: false })

/** JSON text content (a picture the op answers with shows as an image block) — the one result shape every tool returns on success. */
function ok(payload: unknown, op = 'tool'): CallToolResult {
  // Never more than an agent's tool result takes, whatever the op (tool-answer-fit.ts).
  return { content: toolAnswerContent(payload, { op }) }
}

/** MCP tool error (isError) carrying a human-readable message. */
function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] }
}

/**
 * The ops a `core` server lists in full; every other op is reached through
 * tool_help and tool_call. An engine with no on-demand tool loading (OpenCode,
 * Goose) puts every listed schema into every model call, and all 131 ops came to
 * about 223 KB (some 56k tokens): a local model spent most of a
 * 95 to 172 s Ask Walnut turn reading them, and a context of 32k cut them off
 * (2026-11-01, measured through a proxy in front of Ollama). Claude Code loads
 * MCP tools on demand and keeps the full list.
 */
export const CORE_TOOL_NAMES: readonly string[] = [
  'task_list', 'task_get', 'task_create', 'task_update', 'task_complete', 'task_send',
  'task_history', 'open_items', 'project_list', 'search', 'note_search', 'note_read', 'memory_read',
]

type GatewayHandler = (args: Record<string, unknown>) => Promise<CallToolResult>

/** Register the two tools that reach every op a `core` server does not list; returns their handlers. */
function registerOpGateway(server: McpServer, base: string, readonly: boolean): Map<string, GatewayHandler> {
  const allowed = (name: string) => {
    // A model that read the engine's own prefixed names (OpenCode lists walnut_task_list) may send one.
    const op = getOp(name) ?? (name.startsWith('walnut_') ? getOp(name.slice('walnut_'.length)) : undefined)
    return op && listOps({ includeDeprecated: true }).some((o) => o.name === op.name) && (!readonly || op.tags.readonly) ? op : undefined
  }
  const help = async (args: { name?: unknown; filter?: unknown; group?: unknown }): Promise<CallToolResult> => {
    if (typeof args.name === 'string' && args.name) {
      const op = allowed(args.name)
      if (!op) return fail(`No Walnut tool named ${args.name}. Call tool_help with no name for the list.`)
      return ok({ name: op.name, title: op.title, description: op.description, arguments: opInputJsonSchema(op) })
    }
    const word = typeof args.filter === 'string' && args.filter.trim() ? args.filter.trim().toLowerCase() : undefined
    const group = typeof args.group === 'string' && args.group.trim() ? args.group : undefined
    const rows = listOps().filter((op) => !readonly || op.tags.readonly).map((op) => ({ op, group: groupOfOp(op.name, getOpOwner(op.name)) }))
    // No word and no group: every tool name, one line per group (names only, so the answer stays small).
    if (!word && !group) {
      const lines = summarizeGroups(rows).map((g) => `${g.id}: ${rows.filter((r) => r.group === g.id).map((r) => r.op.name).join(', ')}`)
      return { content: [{ type: 'text', text: ['Walnut tools by group. tool_help group=<group> adds their titles; name=<tool> shows one tool\'s arguments.', ...lines].join('\n') }] }
    }
    const shown = rows.filter((r) => (!group || inGroup(r.group, group))
      && (!word || r.op.name.includes(word) || r.op.title.toLowerCase().includes(word)))
    if (shown.length === 0) return { content: [{ type: 'text', text: group && !rows.some((r) => inGroup(r.group, group)) ? `No group named ${group}. Call tool_help with no arguments for the groups.` : 'No tool matches.' }] }
    return { content: [{ type: 'text', text: shown.map((r) => `${r.op.name}: ${r.op.title}`).join('\n') }] }
  }
  const call = async (args: { name?: unknown; args?: unknown }): Promise<CallToolResult> => {
    const op = typeof args.name === 'string' ? allowed(args.name) : undefined
    if (!op) return fail(`No Walnut tool named ${String(args.name)}. Call tool_help with no name for the list.`)
    // A small model often sends the arguments as a JSON string.
    let given = args.args
    if (typeof given === 'string') { try { given = JSON.parse(given) } catch { return fail('tool_call args must be an object of the tool\'s arguments') } }
    if (given !== undefined && (given === null || typeof given !== 'object' || Array.isArray(given))) {
      return fail('tool_call args must be an object of the tool\'s arguments')
    }
    const opArgs = (given ?? {}) as Record<string, unknown>
    return runWithCallId(op.name, opArgs, base)
  }
  server.registerTool('tool_help', {
    title: 'List Walnut tools, or show one tool\'s arguments',
    description: 'Walnut has more tools than the ones listed here (boards, triggers, notes, folders, hosts, time, health and more). '
      + 'With no arguments: every tool name, by group. With group: that group\'s tools with their titles (filter narrows by a '
      + 'word, with or without a group). With name: that tool\'s full description and its argument schema. Then run it with tool_call.',
    inputSchema: {
      name: z.string().optional().describe('A tool name, e.g. "board_post"'),
      group: z.string().optional().describe('A group from the no-argument answer, e.g. "board"'),
      filter: z.string().optional().describe('A word to narrow the list, e.g. "board"'),
    },
    annotations: { readOnlyHint: true },
  }, help)
  server.registerTool('tool_call', {
    title: 'Run any Walnut tool by name',
    description: 'Runs the Walnut tool `name` with `args` (an object with that tool\'s arguments; tool_help name=<tool> shows them).',
    inputSchema: { name: z.string().describe('The tool name, e.g. "board_post"'), args: z.union([z.record(z.string(), z.unknown()), z.string()]).optional().describe('Its arguments, as an object') },
    ...(readonly ? { annotations: { readOnlyHint: true } } : {}),
  }, call)
  return new Map<string, GatewayHandler>([['tool_help', help as GatewayHandler], ['tool_call', call as GatewayHandler]])
}

/**
 * One op call with its own call id (src/lib/op-call-id.ts): a write runs at most once per id,
 * and a call whose answer was lost says so, with the id to read it by (op_result) and the way
 * to run it again safely, never a bare timeout. A model re-running a lost call passes "_call_id".
 */
async function runWithCallId(name: string, given: Record<string, unknown>, base: string): Promise<CallToolResult> {
  const args = { ...given }
  const { callId, bad } = callIdFor(args)
  if (bad) return fail(bad)
  // A read the server's own restart cut short goes again to the next server (ops/restart-ride.ts).
  const r = await executeOpRidingRestart(name, args, { apiBase: base, origin: LOCAL_ORIGIN, callId, callerSid: process.env.WALNUT_SESSION_ID?.trim(), forAgent: 'mcp' })
  if (r.ok) {
    // A call a server answered tells what the session kept of calls no Walnut answered; never waited
    // on, so the report never holds the answer of this long-lived server (the mount of Main, the VPs
    // and the asks).
    void noteSessionAnswered()
    return ok(r.result, name)
  }
  if (r.result !== undefined) return { ...ok(r.result, name), isError: true }
  const text = r.lost || r.unreachable ? [r.message, ...lostCallLines(name, args, callId)].join('\n') : namedOpFailure(r.message, r.code)
  // Kept, with the code its agent reads in this text, when no Walnut answered (providers/session-no-answer.ts).
  const { toolErrorCode } = await import('../core/usage-watch/normalize.js')
  noteSessionFailure(name, toolErrorCode(text), 'mcp')
  return fail(text)
}

/**
 * Register Walnut's registry ops on an McpServer. `readonly` restricts the
 * surface to readonly-tagged ops (nothing that mutates the user's data is even
 * advertised, so a read-only consumer cannot be talked into a write).
 *
 * `role` (experiment mcp_tools_by_role, src/ops/op-groups.ts) lists only that role's groups;
 * `core` wins over it. Listing only: the CallTool handler below runs every op by name.
 */
export function registerWalnutTools(
  server: McpServer,
  options: { readonly?: boolean; apiBase?: string; core?: boolean; role?: ListingRole | ToolListing } = {},
): void {
  const base = resolveApiBase(options.apiBase)
  const role = options.core ? undefined : options.role

  for (const op of listOps()) {
    if (options.readonly && !op.tags.readonly) continue
    if (options.core && !CORE_TOOL_NAMES.includes(op.name)) continue
    if (role && !listedForRole(role, op.name, getOpOwner(op.name))) continue
    server.registerTool(op.name, {
      title: op.title,
      description: op.description,
      // A read-size count shows no most: over it, the op answers with its most (count-cap.ts).
      inputSchema: callerInputShape(op),
      annotations: {
        ...(op.tags.readonly ? { readOnlyHint: true } : {}),
        ...(op.tags.destructive !== undefined ? { destructiveHint: op.tags.destructive } : {}),
      },
      // No 'anthropic/alwaysLoad': Claude Code lists the tools by name and loads a
      // schema when the model asks for it (ToolSearch), as the host server does
      // (src/providers/walnut-mcp-stdio.ts). Loaded up front, the 174 schemas were
      // about 503 KB (some 125K tokens) on every request of Main and every ask:
      // 2026-11-12, Main's context came back to 242K right after each compaction
      // and it compacted three times in three minutes against a 250K window.
    }, async (args: Record<string, unknown>) => {
      // A separate process: the server re-judges its socket, and can only lower this.
      return runWithCallId(op.name, args ?? {}, base)
    })
  }
  const gateway = options.core ? registerOpGateway(server, base, !!options.readonly) : undefined
  // The MCP catalog leaves out old names, but explicit calls from existing clients still go through the same validation and permission checks.
  const callable = new Set(listOps({ includeDeprecated: true }).filter((op) => !options.readonly || op.tags.readonly).map((op) => op.name))
  server.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const viaGateway = gateway?.get(params.name)
    if (viaGateway) return viaGateway(params.arguments ?? {})
    const op = getOp(params.name)
    if (!op || !callable.has(op.name) || (options.readonly && !op.tags.readonly)) return fail(`Tool ${params.name} not found`)
    return runWithCallId(op.name, withToolUseId(op.name, params.arguments ?? {}, params._meta), base)
  })
}
