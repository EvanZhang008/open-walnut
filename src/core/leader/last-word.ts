/**
 * The primary's last word on the companion's copy of its tasks (protocol.ts LeaderHeartbeatFrame `tasksBehind`), kept
 * with the Walnut's id on the companion's disk, so a companion that restarts can still start a task of the primary's
 * own (primary-task.ts). What it may have missed while it was down decides whether the word holds then:
 *
 *   - down again within SHORT_BREAK_MS of the last beat it heard: as a break of the link that short, nothing;
 *   - the primary was away already before it went down: this box had written that it heard no beat for the whole
 *     takeover window and a host it leads said the same (`away`; takeover.ts hostsSayAway). It sends a beat the moment
 *     it is back, so nothing new was said until then. Whether it came back while this box was down, the hosts say:
 *     this box wrote down which of them it led (`led`), and a primary that comes back takes each of those back in the
 *     host's own leader book, which outlives every restart.
 *     One such book that names the primary ends the word; until every one was read it is looked at again;
 *   - else the primary may have come, changed a task and gone: not known (null), until it says it once more.
 *
 * A primary that came back and reached none of those hosts is as one whose link to this box alone was down meanwhile:
 * its own starts wait for this box's journal (offline-merge/companion-start-wait.ts).
 *
 * The same file holds the lead of its own machine as it was last stamped (`led`, backup-leader.ts resume).
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { log } from '../../logging/index.js'
import type { TasksBehind } from '../replication/copy-behind.js'
import { writeFileAtomic } from '../config-file-io.js'
import { SHORT_BREAK_MS } from './protocol.js'
import type { WitnessReport } from './takeover.js'

/** `at`: when the beat that said it was heard. `away`: that primary was silent for the whole window since, here and on the hosts; the hosts led then. */
interface Word { behind: TasksBehind; at: number; away?: { led: string[] } }

export const behindOf = (v: unknown): TasksBehind | null => (v === 'many' ? 'many' : Array.isArray(v) && v.every((x) => typeof x === 'string') ? v as string[] : null)

/** The lead of its own machine: which one, at which epoch, and when it was last held for sure. */
export interface LedStamp { host: string; epoch: number; at: number }

function ledOf(v: unknown): LedStamp | null {
  const raw = v as Partial<LedStamp> | undefined
  return typeof raw?.host === 'string' && typeof raw.epoch === 'number' && typeof raw.at === 'number' ? { host: raw.host, epoch: raw.epoch, at: raw.at } : null
}

function wordOf(v: unknown): Word | null {
  const raw = v as { behind?: unknown; at?: unknown; away?: { led?: unknown } } | undefined
  const behind = behindOf(raw?.behind)
  if (behind === null || typeof raw?.at !== 'number') return null
  const led = behindOf(raw.away?.led)
  return { behind, at: raw.at, ...(Array.isArray(led) ? { away: { led } } : {}) }
}

export function createLastWord(deps: { stateFile: string | null; bootAt: number }) {
  let word: Word | null = null
  let led: LedStamp | null = null
  /** A beat was heard since this process began: what is on disk says nothing more. */
  let heardOne = false
  /** Hosts led before this process began whose book was not read yet. */
  let unread = new Set<string>()
  let written: string | null = null
  let loading: Promise<string | undefined> | null = null
  let writing: Promise<void> = Promise.resolve()

  async function read(): Promise<string | undefined> {
    if (!deps.stateFile) return undefined
    try {
      written = await fsp.readFile(deps.stateFile, 'utf8')
      const raw = JSON.parse(written) as { walnutId?: unknown; word?: unknown; led?: unknown }
      led = ledOf(raw.led)
      const kept = wordOf(raw.word)
      const down = kept ? deps.bootAt - kept.at : -1
      if (kept && !heardOne && down >= 0 && (kept.away || down < SHORT_BREAK_MS)) {
        word = kept
        unread = new Set(kept.away?.led)
        log.leader.info('backup leader: goes on by the primary\'s last word on the task copy', { saidMsBeforeStart: down, primaryWasAway: !!kept.away })
      }
      return typeof raw.walnutId === 'string' ? raw.walnutId : undefined
    } catch { return undefined /* first start */ }
  }

  /** The Walnut id on disk; the word there is taken with it, once. */
  const load = (): Promise<string | undefined> => (loading ??= read())

  /** Everything as it is now, one write after the other. */
  function save(walnutId: string | undefined): Promise<void> {
    const file = deps.stateFile
    if (!file) return Promise.resolve()
    return (writing = writing.then(async () => {
      const id = walnutId ?? await load()
      await load()
      const text = JSON.stringify({ ...(id ? { walnutId: id } : {}), ...(word ? { word } : {}), ...(led ? { led } : {}) })
      if (text === written) return
      try {
        await fsp.mkdir(path.dirname(file), { recursive: true })
        await writeFileAtomic(file, text, 0o600)
        written = text
      } catch (err) {
        log.leader.warn('backup leader: could not save the Walnut id and the primary\'s last word', { error: err instanceof Error ? err.message : String(err) })
      }
    }))
  }

  return {
    load, save,
    /** The lead of its own machine as the file has it (after load). */
    led: (): LedStamp | null => led,
    async stamp(next: LedStamp | null, walnutId: string | undefined): Promise<void> {
      await load()
      led = next
      await save(walnutId)
    },
    /** What the primary last said of the copy; null: not known. */
    now: (): TasksBehind | null => word?.behind ?? null,
    /** When the beat that said it was heard, over a restart too; null: not known. */
    at: (): number | null => word?.at ?? null,
    /** A beat was heard. */
    heard(behind: TasksBehind | null, at: number, walnutId: string | undefined): Promise<void> {
      heardOne = true
      unread.clear()
      word = behind === null ? null : { behind, at }
      return save(walnutId)
    },
    /** No beat for the whole takeover window, and the hosts heard none either; this box leads `led` now. */
    async away(led: string[], walnutId: string | undefined): Promise<void> {
      if (!word) return
      // One led before a restart and not heard since is still to be read.
      word = { ...word, away: { led: [...new Set([...led, ...unread])].sort() } }
      await save(walnutId)
    },
    /** What the hosts led before this process began say of the primary meanwhile. */
    async checkBack(reports: readonly WitnessReport[], walnutId: string): Promise<void> {
      if (!word || unread.size === 0) return
      for (const r of reports) {
        const entry = unread.has(r.host) && !r.error ? r.walnuts?.find((x) => x.walnutId === walnutId) : undefined
        if (!entry) continue
        unread.delete(r.host)
        if (entry.holder !== 'primary') continue
        log.leader.info('backup leader: the primary was back while this box was down; its last word on the task copy counts no more', { host: r.host })
        word = null
        unread.clear()
        await save(walnutId)
        return
      }
    },
  }
}
