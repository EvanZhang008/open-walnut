/**
 * A host replica's write-ahead journal of the plugin sends it counts with its leader
 * (replica/leader-sends.ts): one entry per op id, in this machine's OWN data dir
 * (`cache/plugin-send-journal.json` under the replica's WALNUT_HOME, never the handed-over home).
 *
 *   asking     written before send/begin: the leader may count it, and this machine has not sent it
 *              (it sends only once 'sending' is on disk), so a lost answer is settled as not sent.
 *   sending    the leader said yes: this machine may have sent it; after a crash it is unknown.
 *   reporting  it ended (`outcome`): the report is on its way, sent again until the leader answers.
 *
 * An entry goes once the leader answered its report (or its leftover was settled). Each change is
 * written whole to a file beside it, synced and renamed in place, one write at a time.
 */
import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_HOME } from '../constants.js'

export type JournalState = 'asking' | 'sending' | 'reporting'

export interface JournalEntry {
  pluginId: string
  sendId: string
  state: JournalState
  outcome?: 'sent' | 'not-sent' | 'unknown'
  at: string
}

export function sendJournalFile(home: string = WALNUT_HOME): string {
  return path.join(home, 'cache', 'plugin-send-journal.json')
}

export interface SendJournal {
  get(opId: string): JournalEntry | undefined
  entries(): Array<[string, JournalEntry]>
  /** Durable before it resolves. */
  put(opId: string, e: Omit<JournalEntry, 'at'>): Promise<void>
  drop(opId: string): Promise<void>
}

function readEntries(file: string): Map<string, JournalEntry> {
  const out = new Map<string, JournalEntry>()
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out
    for (const [opId, v] of Object.entries(parsed as Record<string, Partial<JournalEntry>>)) {
      if (!v || typeof v.pluginId !== 'string' || typeof v.sendId !== 'string') continue
      if (v.state !== 'asking' && v.state !== 'sending' && v.state !== 'reporting') continue
      const outcome = v.outcome === 'sent' || v.outcome === 'not-sent' || v.outcome === 'unknown' ? v.outcome : undefined
      out.set(opId, { pluginId: v.pluginId, sendId: v.sendId, state: v.state, ...(outcome ? { outcome } : {}), at: typeof v.at === 'string' ? v.at : '' })
    }
  } catch { /* none yet, or unreadable: nothing left over */ }
  return out
}

let tmpSeq = 0

async function writeDurable(file: string, value: unknown): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${++tmpSeq}.tmp`
  const fh = await fs.promises.open(tmp, 'w', 0o600)
  try {
    await fh.writeFile(`${JSON.stringify(value, null, 2)}\n`)
    await fh.sync()
  } finally {
    await fh.close()
  }
  await fs.promises.rename(tmp, file)
}

const open = new Map<string, SendJournal>()

/** The journal kept in `file`, one per file in a process (read once; every change written through). */
export function openSendJournal(file: string = sendJournalFile()): SendJournal {
  const had = open.get(file)
  if (had) return had
  const entries = readEntries(file)
  let chain: Promise<void> = Promise.resolve()
  const save = (): Promise<void> => {
    const snapshot = Object.fromEntries(entries)
    const run = chain.then(() => writeDurable(file, snapshot))
    chain = run.catch(() => {})
    return run
  }
  const journal: SendJournal = {
    get: (opId) => entries.get(opId),
    entries: () => [...entries],
    put(opId, e) {
      entries.set(opId, { ...e, at: new Date().toISOString() })
      return save()
    },
    drop(opId) {
      if (!entries.delete(opId)) return Promise.resolve()
      return save()
    },
  }
  open.set(file, journal)
  return journal
}

/** Tests: the next open reads its file again, as a new process would. */
export function _forgetSendJournalsForTesting(): void {
  open.clear()
}
