/**
 * The PreCompact hook every Claude Code session gets: its output joins the instructions the summary is
 * written by (checked on CLI 2.1.356), so a compaction, automatic or asked for, never turns a broken rule
 * into a habit (core/org/source-check.ts SUMMARY_KEEPS_RULES says why). A fixed line, no call to Walnut:
 * a compaction never waits on it. WALNUT_COMPACT_SUMMARY_RULE=0 on the server turns it off.
 */
import { SUMMARY_KEEPS_RULES } from '../core/org/source-check.js'

const HOOK_TIMEOUT_SECS = 5

export const COMPACT_SUMMARY_COMMAND = `printf '%s\\n' '${SUMMARY_KEEPS_RULES.replace(/'/g, `'\\''`)}'`

export function compactSummaryHooks(env: NodeJS.ProcessEnv = process.env): Record<string, unknown> | null {
  if (env.WALNUT_COMPACT_SUMMARY_RULE === '0') return null
  return { PreCompact: [{ hooks: [{ type: 'command', command: COMPACT_SUMMARY_COMMAND, timeout: HOOK_TIMEOUT_SECS }] }] }
}
