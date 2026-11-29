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
 * How much older than the copy the carry may be (its batch moment against the copy's): its batches ride the copy's,
 * so a carry further behind stopped (its failures are only logged), and its records would set a session back that far.
 */
export const CARRY_MAX_BEHIND_MS = 5 * 60_000

/**
 * The carry this takeover promotes with (TargetState.carry), read once the fence stands; kept from a run before (the
 * fence stood since, so no batch came). Null, with why in the log: no carry here, none complete, one older than the
 * copy by more than CARRY_MAX_BEHIND_MS, or one whose home folder does not show: the sessions in the data home then
 * stay on the old machine's host key. They never run there again either (the old home is handed over): their
 * transcripts stay in the old machine's engine folder of the home.
 */
export async function takeoverCarry(standbyDir: string, st: Pick<TargetState, 'carry' | 'sourceHome'> & { id?: string }): Promise<TargetState['carry'] | null> {
  if (st.carry) return st.carry
  const dir = carryTargetDir(standbyDir)
  const none = async (why: string): Promise<null> => {
    const { log } = await import('../../../logging/index.js')
    log.session.warn('leader takeover: the data home\'s sessions stay on the old machine', { id: st.id, why })
    return null
  }
  if (!fs.existsSync(dir)) return none(`no carry of their records here (${dir})`)
  const target = new StandbyTarget(dir)
  const c = await target.locked(() => target.current()).catch((err: Error) => err)
  if (c instanceof Error) return none(`the carry did not read: ${c.message}`)
  const at = c.state.current
  if (!at) return none('the carry holds no complete batch')
  const copyAt = (await new StandbyTarget(standbyDir).state().catch(() => null))?.current?.takenAt
  const behind = copyAt ? Date.parse(copyAt) - Date.parse(at.takenAt) : NaN
  if (!Number.isFinite(behind)) return none('the carry\'s or the copy\'s batch moment did not read')
  if (behind > CARRY_MAX_BEHIND_MS) return none(`the carry is ${Math.round(behind / 1000)} s older than the copy (batch ${at.batch} of ${at.takenAt}), past ${CARRY_MAX_BEHIND_MS / 1000} s`)
  const homeFolder = homeFolderOfCarry(c.files.map((f) => f.p), st.sourceHome)
  return homeFolder ? { batch: at.batch, homeFolder } : none(`the carry's folders do not show the old home's own (${st.sourceHome})`)
}
