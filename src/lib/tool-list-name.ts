/**
 * The name of a session's Walnut tool list as the host MCP server reads it: the env its spawner sets
 * and the form of a name (core/sessions/tool-listing-key.ts makes one; providers/walnut-mcp-stdio.ts
 * keeps the host's last whole list under it). No imports: the CLI bundle and the daemon carry this file.
 */

/** The env the host MCP server reads its session's list names from, the best first, joined by commas (wn-cli.ts runMcpServer). */
export const WALNUT_MCP_LISTING_ENV = 'WALNUT_MCP_LISTING'

/** 16 hex characters: a list name, and the hash a kept list's file is named by. Anything else names no file. */
export const HEX16_NAME = /^[0-9a-f]{16}$/

/** The most list names one session is given. */
const LIST_NAMES_MAX = 8

/** The list names an env value (or a start's bundle) holds, in order; what is no name is left out. */
export function listNamesOf(value: unknown): string[] {
  const parts = typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : []
  return parts.filter((v): v is string => typeof v === 'string' && HEX16_NAME.test(v)).slice(0, LIST_NAMES_MAX)
}
