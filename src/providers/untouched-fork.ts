/**
 * A fork whose CLI ended before its first line wrote no transcript: Claude Code writes a fork's
 * `<new id>.jsonl` only with the first stdin line (real CLI 2.1.322, 2026-11-29: an idle
 * `--resume <P> --fork-session --session-id <N>` ran 9 s and left nothing; lane-fork.ts says the
 * same of a lane). Resuming such a session dies with "No conversation found", and starting it
 * fresh under its id loses the conversation it was forked to carry (a moved org node's whole
 * history). So its next start forks again from the parent it names (`forkedFromSessionId`, cut at
 * `rewoundAtMessageUuid` when it was a rewind), found in the same folder on the same host (a
 * move's placed copy is there too). Every fork goes this way: a lane, a side thread, a rewind, a
 * move.
 */
import type { SessionRecord } from '../core/types.js'

const MAX_HOPS = 5

export interface ForkAgain { parent: string; rewoundAt?: string }

/**
 * The parent an untouched fork forks again from, or null: not a fork, a scoped session (never
 * forked), or no ancestor's transcript in the folder. An untouched parent is skipped for its own
 * parent (it would have forked from that one), except under a rewind, whose cut names a turn of
 * the parent itself.
 */
export async function forkAgainFrom(
  record: Pick<SessionRecord, 'forkedFromSessionId' | 'rewoundAtMessageUuid' | 'profile'> | null | undefined,
  o: { found: (sid: string) => Promise<boolean>; parentOf: (sid: string) => Promise<string | undefined> },
): Promise<ForkAgain | null> {
  if (!record?.forkedFromSessionId || record.profile?.areaId) return null
  const rewoundAt = record.rewoundAtMessageUuid
  const seen = new Set<string>()
  let sid: string | undefined = record.forkedFromSessionId
  for (let hop = 0; sid && !seen.has(sid) && hop < MAX_HOPS; hop++) {
    seen.add(sid)
    if (await o.found(sid).catch(() => false)) return { parent: sid, ...(rewoundAt ? { rewoundAt } : {}) }
    if (rewoundAt) return null
    sid = await o.parentOf(sid).catch(() => undefined)
  }
  return null
}

/** `--resume <own>` becomes `--resume <parent> --fork-session --session-id <own>` (with the rewind's cut). */
export function forkAgainArgs(args: string[], own: string, again: ForkAgain): void {
  const cut = args.indexOf('--resume-session-at')
  if (cut !== -1) args.splice(cut, 2)
  const at = args.indexOf('--resume')
  const fork = ['--resume', again.parent, '--fork-session', '--session-id', own, ...(again.rewoundAt ? ['--resume-session-at', again.rewoundAt] : [])]
  if (at !== -1) args.splice(at, 2, ...fork)
  else args.push(...fork)
}
