/**
 * The in-process session daemon on this server's memory ledger (in-process-daemon.ts registers it).
 * The runtime shares this heap, so what it holds is the server's too: its rows (daemon-memory.ts)
 * join the ledger as holders, and every `memory sample` says how many CLI sessions it runs
 * (`cliSessions`, `running/managed`), so the live heap can be read against them.
 *
 * One reading serves every holder of one sample (READING_MS): the four rows come from one walk.
 */
import { registerMemoryHolder, registerSampleNote } from '../core/observability/memory-ledger.js'
import type { DaemonMemoryReading } from './daemon-memory.js'

/** The holders, by row name, and their budgets. */
/** The in-process process manager's holders' budgets (registered when it starts in this process). */
export const BUDGETS: Record<string, number> = {
  'daemon.sessions': 128 * 1048576,
  'daemon.sendQueues': 64 * 1048576,
  'daemon.agentSubs': 16 * 1048576,
  'daemon.pending': 8 * 1048576,
}
const READING_MS = 1_000

/** The readings of every runtime in this process as one (null when none runs). */
export function sumDaemonMemory(readings: Array<DaemonMemoryReading | null>): DaemonMemoryReading | null {
  const live = readings.filter((r): r is DaemonMemoryReading => !!r)
  if (live.length < 2) return live[0] ?? null
  const rows = new Map<string, DaemonMemoryReading['rows'][number]>()
  for (const row of live.flatMap((r) => r.rows)) {
    const had = rows.get(row.name)
    rows.set(row.name, had ? { ...had, entries: had.entries + row.entries, objects: had.objects + row.objects, bytes: had.bytes + row.bytes } : row)
  }
  return {
    ...live[0]!, rows: [...rows.values()],
    cliRunning: live.reduce((n, r) => n + r.cliRunning, 0), cliSessions: live.reduce((n, r) => n + r.cliSessions, 0),
  }
}

/** Register the in-process daemon's rows; `read` answers null while no runtime runs here (or one built before memory()). Returns the unregister. */
export function registerInProcessDaemonMemory(read: () => DaemonMemoryReading | null, now: () => number = Date.now): () => void {
  let last: { at: number; reading: DaemonMemoryReading | null } | null = null
  const reading = (): DaemonMemoryReading | null => {
    const t = now()
    if (!last || t - last.at >= READING_MS) last = { at: t, reading: read() }
    return last.reading
  }
  const offs = Object.entries(BUDGETS).map(([name, budgetBytes]) => registerMemoryHolder({
    name, budgetBytes,
    read: () => {
      const row = reading()?.rows.find((r) => r.name === name)
      return row ? { entries: row.entries, objects: row.objects, bytes: row.bytes } : { entries: 0 }
    },
  }))
  offs.push(registerSampleNote('cliSessions', () => {
    const r = reading()
    return r ? `${r.cliRunning}/${r.cliSessions}` : 'none in process'
  }))
  return () => { for (const off of offs) off() }
}
