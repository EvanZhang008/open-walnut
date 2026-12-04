/**
 * CLI: `open-walnut mcp list | <server> tools list | help <tool> | call <tool> '{json}'`.
 *
 * The hub twin of the in-session `walnut mcp` (src/providers/wn-cli.ts): same parsing and output
 * (src/providers/mcp-cli-args.ts), run through the mcp_* ops against the local server. Bare
 * `open-walnut mcp` is still Walnut's own stdio MCP server (./mcp.ts).
 */

import {
  MCP_CLI_HELP, formatMcpServers, formatMcpToolHelp, formatMcpTools, isNotReadOnlyRefusal, parseMcpCliArgs,
} from '../providers/mcp-cli-args.js'

export async function runMcpClient(argv: string[], options: { apiUrl?: string } = {}): Promise<void> {
  const parsed = parseMcpCliArgs(argv)
  if (parsed.kind === 'mcp.usage') {
    if (parsed.message) {
      console.error(`${parsed.message.replace(/walnut mcp/g, 'open-walnut mcp')}\nrun \`open-walnut mcp --help\` for usage`)
      process.exitCode = 2
      return
    }
    console.log(MCP_CLI_HELP.replace(/walnut mcp/g, 'open-walnut mcp'))
    return
  }

  let toolArgs: Record<string, unknown> = {}
  if (parsed.kind === 'mcp.call') {
    const { classifyArgsSource, parseToolArgs } = await import('../providers/tool-args-source.js')
    const source = classifyArgsSource(parsed.rawJson, process.stdin.isTTY === true)
    if (source.kind === 'usage-error') {
      console.error(source.message)
      process.exitCode = 2
      return
    }
    let rawJson = source.kind === 'inline' ? source.json : ''
    try {
      if (source.kind === 'file') rawJson = await (await import('node:fs/promises')).readFile(source.path, 'utf-8')
      else if (source.kind === 'stdin') {
        rawJson = await new Promise<string>((resolve) => {
          let buf = ''
          process.stdin.setEncoding('utf-8')
          process.stdin.on('data', (chunk) => { buf += chunk })
          process.stdin.on('end', () => resolve(buf))
        })
      }
    } catch (err) {
      console.error(`cannot read arguments: ${err instanceof Error ? err.message : String(err)}`)
      process.exitCode = 2
      return
    }
    const args = parseToolArgs(rawJson)
    if (!args.ok) {
      console.error(args.message)
      process.exitCode = 2
      return
    }
    toolArgs = args.args
  }

  await import('../ops/index.js')
  // A read the server's own restart cut short goes again to the next server (ops/restart-ride.ts).
  const { executeOpRidingRestart } = await import('../ops/restart-ride.js')
  const { LOCAL_ORIGIN } = await import('../lib/caller-origin.js')
  // Each call's id (src/lib/op-call-id.ts): a lost answer says how to read it, never a bare timeout.
  const { lostCallLines, newCallId } = await import('../lib/op-call-id.js')
  const { mcpWaitMs } = await import('../providers/gateway-request.js')
  const { cliOpCaller } = await import('../lib/cli-sender.js')
  const { noteSessionAnswered, noteSessionFailure } = await import('../providers/session-no-answer.js')
  const { toolErrorCode } = await import('../core/usage-watch/normalize.js')
  const caller = cliOpCaller()
  const run = async (name: string, args: Record<string, unknown>) => {
    const callId = newCallId()
    const r = await executeOpRidingRestart(name, args, {
      origin: LOCAL_ORIGIN, ...caller, callId, ...(options.apiUrl ? { apiBase: options.apiUrl } : {}),
    // A lost read goes again once inside what an MCP call waits (ops/restart-ride.ts); a `_call_id` re-run never.
    }, { lostWaitMs: mcpWaitMs() })
    if (!r.ok && r.lost) console.error(lostCallLines(name, args, callId).join('\n'))
    // A call no Walnut answered is kept under the code its agent reads in the printed message, and
    // a call a server answered tells what the session kept (providers/session-no-answer.ts).
    if (r.ok) await noteSessionAnswered()
    else noteSessionFailure(name, toolErrorCode(r.message))
    return r
  }
  let outcome
  if (parsed.kind === 'mcp.servers') outcome = await run('mcp_servers', {})
  else if (parsed.kind === 'mcp.call') {
    const input = { server: parsed.server, tool: parsed.tool, arguments: toolArgs }
    outcome = await run('mcp_read', input)
    if (!outcome.ok && isNotReadOnlyRefusal(outcome.message)) outcome = await run('mcp_call', input)
  } else outcome = await run('mcp_tools', { server: parsed.server })

  if (!outcome.ok) {
    console.error(outcome.message)
    process.exitCode = 1
    return
  }
  if (parsed.kind === 'mcp.servers') console.log(formatMcpServers(outcome.result))
  else if (parsed.kind === 'mcp.tools') console.log(formatMcpTools(outcome.result))
  else if (parsed.kind === 'mcp.help') {
    const help = formatMcpToolHelp(outcome.result, parsed.tool)
    if (help === null) {
      console.error(`${parsed.server} has no tool named ${parsed.tool}; run \`open-walnut mcp ${parsed.server} tools list\``)
      process.exitCode = 1
      return
    }
    console.log(help)
  } else {
    console.log(JSON.stringify(outcome.result, null, 2))
    if ((outcome.result as { isError?: unknown } | undefined)?.isError === true) process.exitCode = 1
  }
}
