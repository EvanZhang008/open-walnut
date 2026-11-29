/**
 * The sessions in the data home after an automatic takeover (docs/reference/leader-switch.md, "Automatic takeover").
 * A manual switch's old leader stops them, carries their records one last time and names that carry batch and its home's
 * engine folder in its final mark (final-stop.ts). A takeover's old leader is gone: the new leader takes the carry as its
 * last periodic batch left it (`<standby dir>/carry`, session-carry.ts), read under that target's lock once the fence
 * stands (fence.ts), so no batch of the old leader lands in it meanwhile. With it, the promotion moves those sessions
 * here as a switch does (session-hosts.ts homeSessions), and the new leader places their records once it leads
 * (home-session-runtime.ts placeAfterCommit). What that batch lacks is lost to them: the turns after it (a session's
 * transcript may also hold a turn more than the copy, the two batches are taken a moment apart), and a session the
 * carry never held ends with why (its history is not on this machine).
 *
 * The old home's engine folder is the old machine's name for it (its real path, encoded: a symlinked parent spells it
 * longer than the home's path), so it is read from the carry itself: every folder the carry holds is the home's or one
 * under it (session-carry.ts carrySelection), so the home's is the one every other starts with.
 */
import fs from 'node:fs'
import { StandbyTarget } from '../../standby/target.js'
import { carryTargetDir } from '../../standby/target-files.js'
import { encodeProjectPath } from '../../session-file-reader.js'
import type { TargetState } from './flow.js'

/** The old home's engine folder among the carry's paths (`projects/<folder>/...`), or null when they do not show it. */
export function homeFolderOfCarry(paths: readonly string[], oldHome: string): string | null {
  const folders = new Set<string>()
  for (const p of paths) {
    const m = /^projects\/([^/]+)\//.exec(p)
    if (m) folders.add(m[1])
  }
  const [home, ...under] = [...folders].sort((a, b) => a.length - b.length || (a < b ? -1 : 1))
  if (!home || !under.every((f) => f.startsWith(`${home}-`))) return null
  // A carry without the home's own folder (Main never ran there, or it was cleared) would name a folder under it: the
  // home's ends with the home's last two parts (`/u/.open-walnut`), which a link above them leaves as they are. Not
  // shown: none, never a guess (the sessions then stay where they ran).
  const want = encodeProjectPath(`/${oldHome.split('/').filter(Boolean).slice(-2).join('/')}`)
  return home.endsWith(want) ? home : null
}

/**
 * The carry this takeover promotes with (TargetState.carry), read once the fence stands; kept from a run before (the
 * fence stood since, so no batch came). Null: no carry here, none complete, or one whose home folder does not show:
 * the sessions in the data home then stay on the old machine's host key, as before the carry existed.
 */
export async function takeoverCarry(standbyDir: string, st: Pick<TargetState, 'carry' | 'sourceHome'>): Promise<TargetState['carry'] | null> {
  if (st.carry) return st.carry
  const dir = carryTargetDir(standbyDir)
  if (!fs.existsSync(dir)) return null
  const target = new StandbyTarget(dir)
  const c = await target.locked(() => target.current()).catch(() => null)
  const batch = c?.state.current?.batch
  if (batch === undefined || batch === null) return null
  const homeFolder = homeFolderOfCarry(c!.files.map((f) => f.p), st.sourceHome)
  return homeFolder ? { batch, homeFolder } : null
}
