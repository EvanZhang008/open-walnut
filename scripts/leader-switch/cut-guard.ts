/**
 * The guard behind every cut the remote rehearsal makes (remote-rehearsal.ts withCut): while a witness is declared down,
 * no way of any machine's permit client may answer it. A machine's leader status says how many renews each witness
 * answered (`permit.renewRtt`: witness, the way it last answered by, count). Sampled once the cut had time to take hold,
 * a count that went up means an answer came in while the witness was cut: a way the cut left open. That is a fault of
 * the rehearsal's cut, never a product result (the product is right to keep acting on a majority it still reaches; run 7
 * of rehearsal (b), 2026-12-03: the 'link' way over the daemon link to B's host replica kept two of three, and
 * `two-down` and `cut-after-commit` failed only after B had led once).
 */

/** One row of a leader status's `permit.renewRtt`. */
export interface RenewRow { witness: string; way?: string; count: number }

/** A way that answered during the cut. */
export interface OpenWay { machine: string; witness: string; way: string; answers: number }

export class CutWatch {
  private last = new Map<string, number>()
  private found = new Map<string, OpenWay>()
  /**
   * `cut`: the witness ids declared down. `keptBy(id)`: the machine that keeps a witness and answers for it by way a
   * (here, no network at all, so no cut can take it from that machine's own client), or null.
   */
  constructor(private readonly cut: readonly string[], private readonly keptBy: (id: string) => string | null) {}

  /**
   * One sample of a machine's rows. The first pass (`baseline`) only records what the machine's client had answered by then;
   * after it, every answer counts. `rows`: undefined when the status could not be read (nothing is known: the last count
   * stands), null when the machine has no permit client now (its next one starts from nothing).
   */
  see(machine: string, rows: readonly RenewRow[] | null | undefined, baseline = false): void {
    if (rows === undefined) return
    for (const id of this.cut) {
      if (this.keptBy(id) === machine) continue
      const key = `${machine}\u0000${id}`
      const row = rows?.find((r) => r.witness === id)
      if (!row) { this.last.delete(key); continue }
      const before = this.last.get(key)
      this.last.set(key, row.count)
      if (baseline) continue
      // A client the baseline never saw (no row then, or a count below the last: a new leader process) began inside the cut:
      // all it has answered was answered there.
      const since = before === undefined || row.count < before ? row.count : row.count - before
      if (since <= 0) continue
      const seen = this.found.get(key)
      this.found.set(key, { machine, witness: id, way: row.way ?? 'an unnamed way', answers: since + (seen?.answers ?? 0) })
    }
  }

  open(): OpenWay[] {
    return [...this.found.values()]
  }

  /** The plain-words result: what the check says, and what it found. */
  describe(): string {
    const open = this.open()
    if (!open.length) return `no way to ${this.cut.join(', ')} answered while it was cut`
    return open.map((o) => `the cut left way ${o.way} to ${o.witness} open (${o.machine}'s permit client had ${o.answers} renew(s) answered by it)`).join('; ')
  }
}
