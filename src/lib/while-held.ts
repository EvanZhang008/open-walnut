/**
 * A big value made on demand, found again for as long as someone still uses it.
 *
 * A cache that lets a value go (its keep time over, or memory short) frees nothing while an earlier
 * asker still works with it: the next ask then makes a second copy beside the first. 2026-12-31: with
 * memory short nothing was kept, so each of 17 hosts updating over a slow link held its own 92 MB gz
 * and its own 40 MB delta of the same build for the length of its upload, about 1 GB more than one of
 * each. So a cache of big values also notes them here: this keeps none alive, it only finds the one
 * that is alive anyway.
 */
export interface HeldRef<V extends object> { deref(): V | undefined }
/** How a value is pointed at without keeping it (a test decides when it is gone). */
export type HoldWeakly = <V extends object>(value: V) => HeldRef<V>

export class WhileHeld<K, V extends object> {
  private readonly refs = new Map<K, HeldRef<V>>()

  constructor(private readonly weakly: HoldWeakly = (value) => new WeakRef(value)) {}

  note(key: K, value: V): void {
    // One key's value can go for good (an old build's plan): its empty entry goes with the next note.
    for (const [k, ref] of this.refs) if (!ref.deref()) this.refs.delete(k)
    this.refs.set(key, this.weakly(value))
  }

  find(key: K): V | undefined {
    const value = this.refs.get(key)?.deref()
    if (!value) this.refs.delete(key)
    return value
  }
}
