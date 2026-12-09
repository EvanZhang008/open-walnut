/**
 * How the switch command and `walnut leader status` read the witnesses (read only). Local witnesses
 * are read from this process. Remote witnesses are read only through a running leader server of
 * this Walnut (its runtime's own links, GET /api/leader/witnesses): a command-line process opens no
 * host link, because a pooled link describes the Walnut to the host. With no server to ask, the
 * caller's `own` read (a machine's ways a and b, which need no link: witness-reach.ts) is tried;
 * with neither the reader says so and never guesses.
 */
import { majorityOf, type PermitRecord } from '../permit/types.js'
import { openPermitClient, readStanding } from './permit-ops.js'
import { isRemoteWitness, type LeaderSwitchSettings } from './settings.js'

export interface WitnessReading {
  /** The record a majority holds (null: none ever), or undefined when no record has a majority among the answers. */
  standing: PermitRecord | null | undefined
  answered: number
  /**
   * Read through a leading server only (runtime.ts readWitnesses): the witnesses that answered it holding no record of
   * that server (they missed its records and keep an older one). Absent: not known (no leading server read them).
   */
  behind?: string[]
  /** Read through a server: whether it led when its read ended (false: it no longer leads, and `behind` is not known). Absent: no server read. */
  leading?: boolean
  /**
   * Read through a server: the witnesses that answered this read (whatever record they hold), from its sightings; one
   * found absent (no witness set up there) is not among them. Absent: not known (an older server says no sightings), so a witness
   * missing from `behind` may only have given no answer.
   */
  heard?: string[]
}

/** The server a command may ask: its port, and a request to it (`timeoutMs`: longer than the caller's default, for a long read). */
export interface ReadingServer {
  api(method: string, urlPath: string, timeoutMs?: number): Promise<{ status: number; json: unknown }>
}

/** Remote witnesses are listed and no leader server of this Walnut is running to read them. */
export class NoLeaderServerToRead extends Error {
  constructor(detail: string) {
    super(`the witnesses ${detail} are on other machines: no running leader server here reads them, and no majority of them is reached without a leader link (start the leader first)`)
    this.name = 'NoLeaderServerToRead'
  }
}

/**
 * A reader over `settings.witnesses`. `servers`: the running servers to ask, in order, when any witness is
 * remote (the first that answers wins). `own`: the read with no server and no link (null: no majority
 * that way); neither usable throws NoLeaderServerToRead. A read's `waitMs` (default one ask, READ_WAIT_MS) is the
 * server's or this process's read wait: one longer than READ_WAIT_MS asks a witness that has not answered again on
 * its next way (permit-ops.ts readStanding). `own` keeps its own waits.
 */
export function makeWitnessReader(id: string, settings: LeaderSwitchSettings, servers: () => ReadingServer[], own?: () => Promise<WitnessReading | null>): (waitMs?: number) => Promise<WitnessReading> {
  const remote = settings.witnesses.filter(isRemoteWitness)
  if (!remote.length) {
    const h = openPermitClient(id, settings.witnesses, settings.params)
    return async (waitMs) => {
      const r = await readStanding(h, waitMs)
      return { standing: r.standing, answered: r.answered }
    }
  }
  return async (waitMs) => {
    const route = waitMs === undefined ? '/api/leader/witnesses' : `/api/leader/witnesses?waitMs=${Math.round(waitMs)}`
    // A long read may also wait its turn behind a renewal in the server's permission queue: the request outlasts both.
    const timeoutMs = waitMs === undefined ? undefined : waitMs + 10_000
    for (const server of servers()) {
      const r = await server.api('GET', route, timeoutMs).catch(() => null)
      const j = r?.json as { ok?: boolean; standing?: PermitRecord | null; agreed?: boolean; answered?: number; behind?: unknown; leading?: unknown; sightings?: unknown } | null | undefined
      if (r?.status === 200 && j?.ok && typeof j.answered === 'number') {
        const behind = Array.isArray(j.behind) ? j.behind.filter((w): w is string => typeof w === 'string') : undefined
        // runtime.ts readWitnesses: one sighting per witness that answered, and one marked absent per witness that holds nothing.
        const heard = Array.isArray(j.sightings)
          ? j.sightings.flatMap((x) => (x && typeof x === 'object' && typeof (x as { witness?: unknown }).witness === 'string' && !(x as { absent?: unknown }).absent ? [(x as { witness: string }).witness] : [])).sort()
          : undefined
        return { standing: j.agreed === false ? undefined : (j.standing ?? null), answered: j.answered, ...(behind ? { behind } : {}), ...(typeof j.leading === 'boolean' ? { leading: j.leading } : {}), ...(heard ? { heard } : {}) }
      }
    }
    const read = own ? await own().catch(() => null) : null
    if (read) return read
    throw new NoLeaderServerToRead(remote.map((w) => w.id).join(', '))
  }
}

/** Whether a majority of the fixed list answered. */
export function majorityAnswered(settings: LeaderSwitchSettings, answered: number): boolean {
  return answered >= majorityOf(settings.witnesses.map((w) => w.id))
}
