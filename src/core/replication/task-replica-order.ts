/**
 * The order a host replica's task copy takes from its leader, applied by moving only the rows out
 * of place (task-manager.ts applyTaskReplica). A task's store order is its SQLite rowid order, and
 * a row can only be moved cheaply to the END (deleted and inserted again, it takes the highest
 * rowid). So the rows kept where they are must be a prefix of the wanted order already in rowid
 * order, and every row after that prefix is inserted again, in order, at the end.
 *
 * Why: the leader's whole-store writes moved each row they changed to the end (INSERT OR REPLACE
 * gave it a new rowid; since 2026-12-10 only a reorder does) while the replica's row copies update
 * rows in place, so nearly every
 * manifest round found the orders apart. Each of them rewrote all ~8,500 rows of the copy
 * (2026-12-02/03 on a dev host: 40 of 62 rounds, each a 2 to 64 s hold of the host service's event
 * loop and about 50 MB of WAL), and every session read of that host waited behind it. Moving only
 * the rows out of place writes the ones the leader moved, a few dozen a round.
 */

/**
 * The rows to insert again at the end, in this order, so that the rowid order `current` becomes
 * `order` followed by the rows `order` does not name (in their current order). Ids `order` names
 * that are not in `current` are left out. Empty when the order already holds.
 */
export function rowsToReappend(current: readonly string[], order: readonly string[]): string[] {
  const at = new Map<string, number>()
  current.forEach((id, i) => at.set(id, i))
  const want: string[] = []
  const named = new Set<string>()
  for (const id of order) if (at.has(id) && !named.has(id)) { named.add(id); want.push(id) }
  for (const id of current) if (!named.has(id)) want.push(id)
  // The longest prefix of `want` already in rowid order stays; the rest moves.
  let kept = 0
  let last = -1
  while (kept < want.length) {
    const p = at.get(want[kept])!
    if (p < last) break
    last = p
    kept++
  }
  return want.slice(kept)
}
