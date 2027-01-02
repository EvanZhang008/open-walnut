/**
 * One key order for the many records of one kind a cache keeps.
 *
 * The engine keeps a hidden shape for each order an object's keys were set in, and one for every
 * step on the way there. Rows whose keys come in an order of their own share almost none of them:
 * the health monitor's 1,560 minute rows of about 116 numbers held 84,000 shapes, and 12,000 once
 * their keys had one order, the key most rows have first (2027-01-02).
 *
 * Only for objects whose text nobody compares or hashes: a cached session record's key order is in
 * the hash its copies on the hosts are compared by (replication/kinds/sessions.ts), so those rows
 * in a new order would all be sent again.
 */
export class KeyOrder {
  private readonly counts = new Map<string, number>()
  private ranks = new Map<string, number>()

  /** Count one record's keys, before settle(). */
  count(record: object): void {
    for (const key of Object.keys(record)) this.counts.set(key, (this.counts.get(key) ?? 0) + 1)
  }

  /** The order of the records counted: the key most of them have first, equals by name. */
  settle(): void {
    const byCount = [...this.counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    this.ranks = new Map(byCount.map(([key], rank) => [key, rank]))
    this.counts.clear()
  }

  /** `record` if its keys are in the order, else a new object of the same values in it. A key never seen goes last from then on. */
  place<T extends object>(record: T): T {
    const keys = Object.keys(record)
    let last = -1
    let inOrder = true
    for (const key of keys) {
      let rank = this.ranks.get(key)
      if (rank === undefined) this.ranks.set(key, rank = this.ranks.size)
      if (rank < last) inOrder = false
      last = rank
    }
    if (inOrder) return record
    keys.sort((a, b) => this.ranks.get(a)! - this.ranks.get(b)!)
    return Object.fromEntries(keys.map((key) => [key, (record as Record<string, unknown>)[key]])) as T
  }
}
