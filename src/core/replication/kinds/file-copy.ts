/**
 * The follower store of a copy kind whose copy is ONE file under the replica's
 * cache (docs/plan/walnut-replica-servers-impl.md, section 4: prefs and config
 * live in `cache/replica/<kind>.json`). That file holds the copy state and the
 * rows together: `{v:1, asOf, at, hashes, rows:{key: row}}`, written at 0600
 * in a 0700 dir through a temp file and a rename (writeCopyFile). The host's
 * choice turning the kind off leaves `{v:1, off:true}` (gate.ts markCopyOff),
 * which reads as no copy.
 *
 * `admit` is the host's own check of a row before it is written (the config
 * copy runs the secret check again): a row it refuses is skipped, not stored,
 * and the leader sees it as not stored.
 *
 * Reads answer from memory: what the file says, read once and then replaced by
 * what this process writes to it (only this process writes it: the follower's
 * rounds and the purge, both here). A read never touches the disk again until
 * the copy is reset. A host replica's getConfig reads two copies at every call
 * (config, and prefs for the favorites, 423 KB on a real host): with a file read
 * and a whole parse at each, these reads were the largest holder of its loop
 * while it started (2026-12-15 stall profiles). Every read hands out its own copy
 * of what it returns (structuredClone), as a parse of the file did: a caller may
 * change what it got without changing the next read.
 */

import fsp from 'node:fs/promises'
import { log } from '../../../logging/index.js'
import { createRowSetFollower, serialChain, writeCopyFile, type RowSetFollower, type RowSetState } from '../kind-follower.js'
import { copyRefusal, copyStateFile, markCopyOff } from './gate.js'

interface FileShape<Row> extends RowSetState { v: 1; rows: Record<string, Row> }

export interface FileCopySpec<Row> {
  kind: string
  schemaVersion: number
  label: string
  removalFloor: number
  isRow(v: unknown): v is Row
  key(row: Row): string
  hash?(row: Row): string
  /** The host's check before it writes a row: false skips it. */
  admit?(row: Row): boolean
  /** After the copy changed here (rows written or removed, the kind purged). Never throws into the round. */
  onChanged?(): void
}

export interface FileCopy<Row> {
  follower(): RowSetFollower
  /** The copy's rows by key, or null when there is none (never copied, or turned off). */
  read(): Promise<Record<string, Row> | null>
  /** One row of the copy; undefined when the copy has no such row, null when there is no copy. */
  readRow(key: string): Promise<Row | undefined | null>
  /**
   * A reader of what `fn` makes of the rows, made once per change of the copy (`fn` must read
   * nothing but its argument); null when there is no copy.
   */
  derive<T>(fn: (rows: Readonly<Record<string, Row>>) => T): () => Promise<T | null>
  /** This box's clock when the last manifest (or a matched round) arrived; 0 when there is none. */
  heardAt(): Promise<number>
  /**
   * Moves each time this process changes the copy or forgets it (a write, the purge, reset): a
   * reader that builds on several copies keeps what it built while their versions stay.
   */
  version(): number
  reset(): void
}

/** What a copy's file says, as this process last read or wrote it. */
interface View<Row> { at: number; rows: Record<string, Row> }

/** How many refused rows one copy remembers having said (a leader with many rows this replica refuses). */
const REFUSED_SAID_CAP = 256

export function createFileCopy<Row>(spec: FileCopySpec<Row>): FileCopy<Row> {
  const file = () => copyStateFile(spec.kind)
  /** The refused rows already said (key and content), so a row the leader sends every round is said once. */
  const refusedSaid = new Set<string>()
  let mem: FileShape<Row> | null = null
  let serial = serialChain()
  let follower: RowSetFollower | null = null
  /** The reads' copy (see the header): undefined until the file is read, null while there is no copy. */
  let view: View<Row> | null | undefined
  let version = 0
  let loading: Promise<void> | null = null
  /** The file changed here: the reads answer `next` (undefined: read the file again). */
  const viewIs = (next: View<Row> | null | undefined): void => { view = next; version++ }

  const readFile = async (): Promise<FileShape<Row> | null> => {
    try {
      const raw = JSON.parse(await fsp.readFile(file(), 'utf8')) as Partial<FileShape<Row>> & { off?: unknown }
      if (raw?.v !== 1 || raw.off === true || !raw.hashes || typeof raw.hashes !== 'object' || !raw.rows || typeof raw.rows !== 'object') return null
      const rows: Record<string, Row> = {}
      for (const [k, r] of Object.entries(raw.rows)) if (spec.isRow(r) && spec.key(r) === k) rows[k] = r
      return { v: 1, asOf: Number(raw.asOf) || 0, at: Number(raw.at) || 0, order: [], hashes: raw.hashes as Record<string, string>, rows }
    } catch { return null }
  }
  const loadMem = async (): Promise<FileShape<Row>> => {
    mem ??= (await readFile()) ?? { v: 1, asOf: 0, at: 0, order: [], hashes: {}, rows: {} }
    return mem
  }
  const persist = async (): Promise<void> => {
    const m = mem
    if (!m) return
    // What the file holds once written. The rows map is the reads' own (the next round changes
    // mem's); a row object is never changed in place, only replaced.
    const next: View<Row> = { at: m.at, rows: { ...m.rows } }
    try {
      await writeCopyFile(file(), { v: 1, asOf: m.asOf, at: m.at, hashes: m.hashes, rows: m.rows })
    } catch (err) {
      // Whether the file changed is not known: the next read reads it.
      viewIs(undefined)
      throw err
    }
    viewIs(next)
  }
  /** The file read once, unless this process wrote it or forgot it meanwhile. */
  const load = async (): Promise<void> => {
    const at = version
    try {
      const f = await readFile()
      if (version === at && view === undefined) view = f ? { at: f.at, rows: f.rows } : null
    } finally {
      loading = null
    }
  }
  /** `fn` of the reads' copy, run in the same turn that found it (so a write cannot come between). */
  const withView = async <T>(fn: (v: View<Row> | null) => T): Promise<T> => {
    while (view === undefined) await (loading ??= load())
    return fn(view)
  }

  const make = (): RowSetFollower => createRowSetFollower<Row>({
    kind: spec.kind,
    schemaVersion: spec.schemaVersion,
    label: spec.label,
    log: log.session,
    removalFloor: spec.removalFloor,
    ordered: false,
    serial: (fn) => serial(fn),
    refuse: copyRefusal,
    ...(spec.hash ? { hash: spec.hash } : {}),
    // The state IS the file's object: the follower updates asOf, at and hashes in place, save writes them.
    load: async (): Promise<RowSetState> => loadMem(),
    save: persist,
    isRow: spec.isRow,
    key: spec.key,
    localKeys: async () => Object.keys((await loadMem()).rows),
    apply: async ({ rows, removeIds }) => {
      const m = await loadMem()
      const skipped: string[] = []
      for (const k of removeIds ?? []) delete m.rows[k]
      for (const r of rows ?? []) {
        if (spec.admit && !spec.admit(r)) {
          skipped.push(spec.key(r))
          // The leader sends a refused row again every round (it is not stored here): one line per row as it is.
          const seen = `${spec.key(r)}|${JSON.stringify(r)}`
          if (!refusedSaid.has(seen)) {
            refusedSaid.add(seen)
            if (refusedSaid.size > REFUSED_SAID_CAP) refusedSaid.delete(refusedSaid.values().next().value as string)
            log.session.warn(`${spec.label}: refused a row`, { kind: spec.kind, key: spec.key(r) })
          }
          continue
        }
        // Replaced, never changed in place: the reads' view (persist) shares the row objects.
        m.rows[spec.key(r)] = r
      }
      await persist()
      return { skipped }
    },
    held: async () => (await import('../../../replica/journal-overlay.js')).journalHeld(spec.kind),
    changed: () => { try { spec.onChanged?.() } catch { /* a reader's failure never fails the round */ } },
    purge: async () => {
      const removed = Object.keys((await readFile())?.rows ?? {}).length
      try {
        await markCopyOff(spec.kind)
      } catch (err) {
        viewIs(undefined)
        throw err
      }
      mem = null
      viewIs(null)
      return { removed }
    },
  })

  return {
    follower: () => (follower ??= make()),
    read: () => withView((v) => (v ? structuredClone(v.rows) : null)),
    readRow: (key) => withView((v) => (v ? (Object.hasOwn(v.rows, key) ? structuredClone(v.rows[key]) : undefined) : null)),
    derive: <T>(fn: (rows: Readonly<Record<string, Row>>) => T) => {
      let made: { of: View<Row>; value: T } | null = null
      return () => withView((v) => {
        if (!v) return null
        if (made?.of !== v) made = { of: v, value: fn(v.rows) }
        return structuredClone(made.value)
      })
    },
    heardAt: () => withView((v) => v?.at ?? 0),
    version: () => version,
    reset: () => { mem = null; follower = null; serial = serialChain(); viewIs(undefined) },
  }
}
