/**
 * A host_exec line that would kill past the host's own check of what a kill reaches (/bin/kill,
 * builtin kill, sudo kill, a computed kill inside ssh: src/providers/kill-guard-core.ts). The rule is
 * the Bash hook's own scanner (pattern-kill-guard-hook.ts), so the two never disagree.
 */
import { execFile } from '../../lib/spawn-off-thread.js'
import { log } from '../../logging/index.js'
import { KILL_BYPASS_AWK_ARGS } from '../../providers/pattern-kill-guard-hook.js'

const CHECK_MS = 5_000

/** The refusal of `line`, or null. A scan that cannot run lets it pass: the host still checks every plain kill. */
export async function killBypassRefusal(line: string): Promise<string | null> {
  if (process.env.WALNUT_KILL_GUARD === '0' || !/kill/i.test(line)) return null
  return new Promise((resolve) => {
    const child = execFile('awk', KILL_BYPASS_AWK_ARGS, { timeout: CHECK_MS, maxBuffer: 64 * 1024 }, (err, stdout) => {
      if (err) { log.session.warn('host_exec: a kill line could not be scanned', { error: err.message }); return resolve(null) }
      const text = String(stdout).trim()
      if (!text.startsWith('Walnut refused')) return resolve(null)
      try { resolve(JSON.parse(`"${text}"`) as string) } catch { resolve(text) }
    })
    child.stdin?.on('error', () => { /* it ended first */ })
    child.stdin?.end(JSON.stringify({ command: line }))
  })
}
