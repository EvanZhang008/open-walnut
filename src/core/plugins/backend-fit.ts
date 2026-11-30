/**
 * Whether a machine can do a plugin's work (the experiment `plugin_backend_on_host`): it has every
 * word the plugin's manifest says it needs (`requires`, plugin-requires.ts), read from the machine's
 * durable facts as Automatic reads them (hosts/capability-reader.ts), never a network read. A word
 * the machine has not reported yet is not a yes. Any machine of Walnut's that has them can be picked;
 * the pick is refused with this reason when it has not.
 */
import { missingRequires } from './plugin-requires.js'

/** A capability word as a person reads it (the same words runs-on-view.ts uses). */
const WORDS: Record<string, string> = { macos: 'macOS', linux: 'Linux', windows: 'Windows', ios: 'the iOS tools', browser: 'a browser', docker: 'Docker', 'always-on': 'a machine that stays on' }

function wordOf(w: string): string {
  return WORDS[w] ?? (w.startsWith('mcp:') ? `the ${w.slice(4)} MCP server` : w)
}

function listOf(ws: readonly string[]): string {
  return ws.length <= 1 ? ws.map(wordOf).join('') : `${ws.slice(0, -1).map(wordOf).join(', ')} and ${wordOf(ws.at(-1)!)}`
}

/** Facts of one machine, as capability-reader.ts reads them (null: nothing read of it yet). */
export type HostFacts = { tags: readonly string[]; unknown?: readonly string[] } | null

/**
 * Why `facts`' machine cannot do the work of a plugin that needs `requires`, in a clause that follows
 * "which" ("lacks macOS", "has not said yet whether it has macOS"), or null when it can.
 */
export function hostMisfit(requires: readonly string[] | undefined, facts: HostFacts): string | null {
  const missing = missingRequires(requires, facts?.tags ?? [])
  if (missing.length === 0) return null
  const unknown = facts?.unknown ?? ['*']
  const silent = missing.filter((w) => unknown.some((u) => u === '*' || u === w || (u === 'system' && ['macos', 'linux', 'windows'].includes(w)) || (u === 'mcp' && w.startsWith('mcp:'))))
  if (silent.length === missing.length) return `has not said yet whether it has ${listOf(silent)}`
  return `lacks ${listOf(missing.filter((w) => !silent.includes(w)))}`
}
