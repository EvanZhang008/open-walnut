/**
 * One start of an app that takes words in from the other one: the move (steps.ts), then what the server's
 * drafts would wipe (server-check.ts), then what the person is told. The same for this app
 * (move-in.ts) and for the Swift one (swift/app.ts); neither is held back by it for long.
 */
import { newOthers, readMoveState } from './file'
import { NOT_KEPT, toTell, type Notice } from './notice'
import { readRecord } from './record'
import { askServer, heldWords, portOf, type Held, type ServerDrafts } from './server-check'
import { failedStart, runMove, type Host } from './steps'

export class Start {
  /** Words the server has to be asked about before the console opens; what the person is told waits for that too. */
  private held: Held[] = []
  private heading: Notice = null
  private told = false
  constructor(private h: Host) {}

  /** Never throws. `stopped` rejects past the deadline, or when the person quits. Null: nothing to say, or not yet. */
  async run(stopped: Promise<never>, quits: () => boolean): Promise<Notice> {
    let begun = false
    try { this.heading = await Promise.race([runMove(this.h, () => { begun = true }), stopped]) } catch (err) {
      this.h.log('drafts_not_moved', { error: (err as Error).message })
      // A quit is no failure: the next start goes on.
      if (quits()) return null
      try { this.heading = failedStart(this.h, begun) } catch (e) { this.h.log('drafts_state_not_written', { error: (e as Error).message }) }
    }
    this.held = await heldWords(this.h)
    return this.held.length > 0 ? null : toTell(this.h, this.heading)
  }

  get holds(): boolean { return this.held.length > 0 }
  /** The ports whose server has to answer for them. */
  get ports(): number[] { return this.held.map((o) => portOf(o.origin)) }

  /** A server answers at `port` and its console is about to load: what that would wipe is a file first. Never throws. */
  async beforeConsole(port: number, drafts: () => Promise<ServerDrafts | null>): Promise<Notice> {
    if (!this.holds) return null
    const before = this.held
    try { this.held = await askServer(this.h, before, port, drafts) } catch (err) {
      this.h.log('drafts_not_checked', { error: (err as Error).message })
      this.held = []
      this.heading ??= NOT_KEPT
    }
    if (this.held === before && this.told) return null
    this.told = true
    const notice = toTell(this.h, this.heading)
    this.heading = null
    return notice
  }
}

/** Nothing of this folder is left for a later start: all of the export is in and seen on the disk, and all was said. */
export function settled(dir: string): boolean {
  const { tries, gaveUp, unsaid = [], unasked = {}, toldFiles = [] } = readMoveState(dir)
  return tries === undefined && !gaveUp && unsaid.length === 0 && Object.keys(unasked).length === 0 && readRecord(dir).pending.size === 0 && newOthers(dir, toldFiles).length === 0
}
