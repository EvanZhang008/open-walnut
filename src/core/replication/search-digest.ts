/**
 * One number that says whether two sides hold the same search docs, kept
 * current one doc at a time (core/replication/search-replica*.ts).
 *
 * Each entry is a key and a value (the primary's hash and vector state; on the
 * companion, the stamp that doc arrived with). The digest is the entry count
 * and the sum of a 48-bit hash of every entry, so it does not depend on order
 * and a change costs one subtraction and one addition instead of a pass over
 * twelve thousand docs.
 */

import crypto from 'node:crypto'

const MOD = 2 ** 48

/**
 * The last hash worked out for each key, with the value it was for. A leader's round digests every
 * row of a kind for each target, and an unchanged row hashed again is the same sha1: on the Mac's
 * 8,600 tasks a manifest's digest allocated about 13 MB (a sha1 object and its hex text per row) on
 * every round, some 137 rounds each 5 minutes (2026-12-04, measured on a copy). A key whose value
 * changed is hashed again. Bounded: past MEMO_MAX keys it starts over.
 */
const memo = new Map<string, { value: string; h: number }>()
const MEMO_MAX = 200_000
let computed = 0

export function entryHash48(key: string, value: string): number {
  const hit = memo.get(key)
  if (hit !== undefined && hit.value === value) return hit.h
  const h = entryHash48Fresh(key, value)
  computed++
  if (memo.size >= MEMO_MAX) memo.clear()
  memo.set(key, { value, h })
  return h
}

/** For tests: the hash of one entry worked out afresh, never from the memo. */
export function entryHash48Fresh(key: string, value: string): number {
  return parseInt(crypto.createHash('sha1').update(key).update('\n').update(value).digest('hex').slice(0, 12), 16)
}

/** For tests: how many entry hashes were worked out afresh since this module loaded. */
export const _entryHashesComputedForTesting = (): number => computed

export class DigestMap {
  private readonly byId = new Map<number, { key: string; value: string; h: number }>()
  private readonly idByKey = new Map<string, number>()
  private sum = 0

  get size(): number { return this.byId.size }

  get digest(): string { return `${this.byId.size}.${this.sum.toString(16)}` }

  set(id: number, key: string, value: string): void {
    const old = this.byId.get(id)
    if (old && old.key === key && old.value === value) return
    if (old) this.delete(id)
    const prior = this.idByKey.get(key)
    if (prior !== undefined) this.delete(prior)
    const h = entryHash48(key, value)
    this.byId.set(id, { key, value, h })
    this.idByKey.set(key, id)
    this.sum = (this.sum + h) % MOD
  }

  delete(id: number): void {
    const old = this.byId.get(id)
    if (!old) return
    this.byId.delete(id)
    if (this.idByKey.get(old.key) === id) this.idByKey.delete(old.key)
    this.sum = (this.sum - old.h + MOD) % MOD
  }

  has(id: number): boolean { return this.byId.has(id) }

  valueOfKey(key: string): string | undefined {
    const id = this.idByKey.get(key)
    return id === undefined ? undefined : this.byId.get(id)?.value
  }

  /** The digest of the entries whose key passes `pred` (a follower that keeps less than all). */
  digestWhere(pred: (key: string) => boolean): string {
    let n = 0
    let sum = 0
    for (const e of this.byId.values()) {
      if (!pred(e.key)) continue
      n++
      sum = (sum + e.h) % MOD
    }
    return `${n}.${sum.toString(16)}`
  }

  countValues(pred: (value: string) => boolean): number {
    let n = 0
    for (const e of this.byId.values()) if (pred(e.value)) n++
    return n
  }

  entries(): Array<{ id: number; key: string; value: string }> {
    return [...this.byId].map(([id, e]) => ({ id, key: e.key, value: e.value }))
  }

  clear(): void {
    this.byId.clear()
    this.idByKey.clear()
    this.sum = 0
  }
}
