/**
 * The automatic takeover's wait and copy limit, changed from Settings > Remote Hosts > More settings > Main Walnut
 * (docs/reference/leader-switch-hosts.md, "Automatic takeover"), only while the takeover is on: turning it on stays
 * config.yaml's and the command line's (takeover-window.ts). The write is config.yaml leader_switch.takeover.after_s and
 * max_behind_s, nothing else, each one of the page's choices.
 *
 * Where it takes effect: the standby's watch reads both from its copy's config every round (takeover-watch.ts), so on
 * the standby the new values hold from the first batch taken after the save. Until then the page says what the copy
 * still has, from a record kept beside the home (`local/leader-switch/takeover-limits.json`, this machine's own, never
 * in a copy): what the copy had before the first save it had not taken, and each save since, so a batch taken between
 * two saves names the earlier one's values. "Before" is not known (null) when config.yaml changed after the copy's
 * batch some other way (a hand edit), or the copy holds none yet: the page then claims no value for the standby.
 * The main Walnut itself reads neither number (its renewals carry the copy's proof whatever they are).
 */
import fsp from 'node:fs/promises'
import path from 'node:path'

/** The page's choices: wait 5, 10 or 30 minutes; the copy at most 1, 5 or 15 minutes behind (settings.ts ceilings). */
export const TAKEOVER_AFTER_CHOICES_S = [300, 600, 1_800] as const
export const TAKEOVER_MAX_BEHIND_CHOICES_S = [60, 300, 900] as const

export interface TakeoverLimits { afterS: number; maxBehindS: number }

/** A save from the page: when (ms, taken after its write) and what it saved. */
export interface LimitsSave { at: number; after: TakeoverLimits }

/**
 * The page's saves the standby's copy had not taken when each was made: what the copy had before the first (null: not
 * known), and the saves in order (at most KEEP_SAVES; past that "before" is dropped as not known).
 */
export interface LimitsRecord { v: 1; before: TakeoverLimits | null; saves: LimitsSave[] }

const KEEP_SAVES = 8

export interface LimitsStore { read(): Promise<LimitsRecord | null>; write(r: LimitsRecord): Promise<void> }

export class TakeoverLimitsRefused extends Error {
  constructor(readonly code: 'bad_value' | 'takeover_off' | 'switch_under_way' | 'save_running', message: string, readonly status = 409) { super(message) }
}

export interface TakeoverLimitsDeps {
  now(): number
  /** The takeover's values as config.yaml has them now; null: it is off. */
  current(): TakeoverLimits | null
  /** A switch running from this home, in words, else null. */
  switchUnderWay(): string | null
  /** When the batch the standby copy holds was taken (ms); null: none yet (or no copy); undefined: not read yet. */
  copyTakenAt(): number | null | undefined
  /** When config.yaml last changed (ms), or null. */
  configChangedAt(): Promise<number | null>
  /** Write both into config.yaml while the takeover is on; false when it was off by then (nothing written). */
  write(l: TakeoverLimits): Promise<boolean>
  record: LimitsStore
}

const same = (a: TakeoverLimits, b: TakeoverLimits) => a.afterS === b.afterS && a.maxBehindS === b.maxBehindS

/** The copy took a batch at or after `at` (ms). */
const tookAfter = (taken: number | null | undefined, at: number) => typeof taken === 'number' && taken >= at

let saving = false

/** Save the wait and/or the limit (each one of the choices); the takeover must be on. */
export async function saveTakeoverLimits(d: TakeoverLimitsDeps, want: { afterS?: unknown; maxBehindS?: unknown }): Promise<{ saved: TakeoverLimits; savedAt: number | null; changed: boolean }> {
  const pick = (v: unknown, choices: readonly number[], what: string): number | undefined => {
    if (v === undefined) return undefined
    if (typeof v !== 'number' || !choices.includes(v)) throw new TakeoverLimitsRefused('bad_value', `${what} must be one of ${choices.join(', ')} seconds`, 400)
    return v
  }
  const afterS = pick(want.afterS, TAKEOVER_AFTER_CHOICES_S, 'afterS')
  const maxBehindS = pick(want.maxBehindS, TAKEOVER_MAX_BEHIND_CHOICES_S, 'maxBehindS')
  if (afterS === undefined && maxBehindS === undefined) throw new TakeoverLimitsRefused('bad_value', 'afterS or maxBehindS is needed', 400)
  if (saving) throw new TakeoverLimitsRefused('save_running', 'A change of the takeover\'s wait or limit is being saved now: wait for it to end.')
  saving = true
  try {
    const off = () => new TakeoverLimitsRefused('takeover_off', 'The automatic takeover is off: its wait and limit change here only while it is on. Nothing was changed.')
    const cur = d.current()
    if (!cur) throw off()
    const sw = d.switchUnderWay()
    if (sw) throw new TakeoverLimitsRefused('switch_under_way', `A switch runs now (${sw}): change the takeover once it ends.`)
    const next: TakeoverLimits = { afterS: afterS ?? cur.afterS, maxBehindS: maxBehindS ?? cur.maxBehindS }
    if (same(next, cur)) return { saved: cur, savedAt: null, changed: false }
    const last = await d.record.read().catch(() => null)
    const taken = d.copyTakenAt()
    const newest = last?.saves.at(-1)
    let record: LimitsRecord
    if (last && newest && !tookAfter(taken, newest.at)) {
      // The copy may still lack a save of the record: it keeps its "before", and this save joins the list.
      const drop = last.saves.length >= KEEP_SAVES
      record = { v: 1, before: drop ? null : last.before, saves: last.saves.slice(drop ? -(KEEP_SAVES - 1) : 0) }
    } else {
      // The copy took every save of the record. It has what config.yaml says when its batch came after the file's last
      // change, or after the page's last save of these same values (another setting's write since changes neither).
      const changed = await d.configChangedAt()
      const known = (changed !== null && tookAfter(taken, changed)) || (!!newest && same(newest.after, cur) && tookAfter(taken, newest.at))
      record = { v: 1, before: known ? cur : null, saves: [] }
    }
    if (!await d.write(next)) throw off()
    // After the write: a batch taken before this moment may have either value, so it counts as before the save.
    const savedAt = d.now()
    await d.record.write({ ...record, saves: [...record.saves, { at: savedAt, after: next }] }).catch(() => {})
    return { saved: next, savedAt, changed: true }
  } finally {
    saving = false
  }
}

/** GET /api/leader-hosts `section.takeoverInUse`: what the standby's copy has, against what is saved. */
export interface TakeoverInUse {
  /** The values the standby's copy has, or null: not known (a change by hand since its batch). */
  standby: TakeoverLimits | null
  /** Saved from the page after the batch the copy holds (ms), or null. */
  savedAt: number | null
}

/**
 * What the standby's copy has. While the page's last save is what config.yaml says (no hand edit since): a batch
 * after it gives what is saved; else the values of the last save before its batch, or the record's "before"
 * (`savedAt` then names the save not taken yet). Else what is saved once its batch came after config.yaml's last
 * change, and not known otherwise; not known too before the copy's state is read (a restart) or with no batch yet.
 */
export function takeoverInUse(o: { saved: TakeoverLimits | null; record: LimitsRecord | null; copyTakenAt: number | null | undefined; configChangedAt: number | null }): TakeoverInUse | null {
  if (!o.saved) return null
  const taken = o.copyTakenAt
  if (taken === undefined) return { standby: null, savedAt: null }
  const saves = o.record?.saves ?? []
  const newest = saves.at(-1)
  if (o.record && newest && same(newest.after, o.saved)) {
    if (tookAfter(taken, newest.at)) return { standby: o.saved, savedAt: null }
    let had = taken === null ? null : o.record.before
    if (taken !== null) for (const s of saves) if (s.at <= taken) had = s.after
    return { standby: had, savedAt: newest.at }
  }
  if (o.configChangedAt !== null && tookAfter(taken, o.configChangedAt)) return { standby: o.saved, savedAt: null }
  return { standby: null, savedAt: null }
}

/** The record beside `home`: this machine's own (`local/leader-switch/`, never in a copy). */
export function takeoverLimitsStore(home: string): LimitsStore {
  const file = path.join(home, 'local', 'leader-switch', 'takeover-limits.json')
  const limits = (v: unknown): TakeoverLimits | null => {
    const o = v as Partial<TakeoverLimits> | null
    return o && typeof o.afterS === 'number' && typeof o.maxBehindS === 'number' ? { afterS: o.afterS, maxBehindS: o.maxBehindS } : null
  }
  return {
    read: async () => {
      const r = JSON.parse(await fsp.readFile(file, 'utf8')) as Partial<LimitsRecord> | null
      if (!r || r.v !== 1 || !Array.isArray(r.saves)) return null
      const before = r.before === null ? null : limits(r.before)
      if (before === null && r.before !== null) return null
      const saves: LimitsSave[] = []
      for (const s of r.saves as unknown[]) {
        const o = s as Partial<LimitsSave> | null
        const after = limits(o?.after)
        if (!o || typeof o.at !== 'number' || !after) return null
        saves.push({ at: o.at, after })
      }
      return { v: 1, before, saves }
    },
    write: async (r) => {
      await fsp.mkdir(path.dirname(file), { recursive: true })
      await (await import('../../../utils/fs.js')).writeJsonFile(file, r)
    },
  }
}

/** The save as this server runs it: its config.yaml, its standby copy's batch, the record beside its home. */
export async function productionTakeoverLimitsDeps(home: string): Promise<TakeoverLimitsDeps> {
  const [{ readHomeSwitchConfig }, { modifyConfigDoc }, { toldWindows }, { switchUnderWayAt }, { standbyRunner }] = await Promise.all([
    import('./settings.js'), import('../../config-store.js'), import('./setup-facts.js'), import('./readiness-deps.js'), import('../../standby/runner.js'),
  ])
  const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  return {
    now: Date.now,
    current: () => limitsOf(readHomeSwitchConfig(home).settings?.takeover ?? null),
    switchUnderWay: () => switchUnderWayAt(home),
    copyTakenAt: () => takenAtOf(standbyRunner()?.copyState() ?? null),
    configChangedAt: () => fsp.stat(path.join(home, 'config.yaml')).then((st) => st.mtimeMs, () => null),
    write: async (l) => {
      const wrote = await modifyConfigDoc((doc) => {
        const ls = doc.leader_switch
        if (!obj(ls) || !obj(ls.takeover) || ls.takeover.enabled !== true) return { write: false, result: false }
        ls.takeover.after_s = l.afterS
        ls.takeover.max_behind_s = l.maxBehindS
        return { write: true, result: true }
      })
      if (wrote) await toldWindows().catch(() => {})
      return wrote
    },
    record: takeoverLimitsStore(home),
  }
}

/** The takeover settings (settings.ts TakeoverSettings) in the page's seconds. */
export function limitsOf(t: { afterMs: number; maxBehindMs: number } | null): TakeoverLimits | null {
  return t ? { afterS: Math.round(t.afterMs / 1000), maxBehindS: Math.round(t.maxBehindMs / 1000) } : null
}

/** When the batch a standby copy holds was taken (ms); null: none yet, or no copy; undefined: not read yet (a restart). */
export function takenAtOf(copy: { held?: { takenAt?: string } | null } | null): number | null | undefined {
  if (copy && copy.held === undefined) return undefined
  const ms = copy?.held?.takenAt ? Date.parse(copy.held.takenAt) : NaN
  return Number.isFinite(ms) ? ms : null
}
