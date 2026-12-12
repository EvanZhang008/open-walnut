/**
 * Guard: every name the Mac tells its hosts it drains reaches them.
 *
 * A host's process manager keeps a bounded list of the names in `leader.configure {drains}`
 * (leader-core.ts drainsOf: the first names as sent, up to its cap), and the Mac's list
 * (apply-v2.ts MAC_DRAINS) stood exactly at that cap on 2026-12-12: a change that named one more
 * had it cut on every host with no error anywhere, so the hosts never did what the name asks for
 * and the change looked live (a review found it by a probe through the real book).
 *
 * So, through the real book and its real configure: every name of MAC_DRAINS comes back from
 * drainsFor, none is cut and none is refused as a name, and the list is no longer than the cap.
 * The cap is read from the book itself, never copied here. A new name that does not fit fails
 * here: raise the cap in leader-core.ts in the same change, and keep the new name at the END of
 * MAC_DRAINS, since a host that still has the smaller cap keeps the first names as sent and so
 * loses only the name it does not know.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { createLeaderBook } from '../../src/providers/leader-core.js'

const HOME = '/home/marina/.walnut-home'
const dirs: string[] = []

function book() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-drains-cap-'))
  dirs.push(dir)
  return createLeaderBook({
    fs, path, dir, now: () => 2_000_000, keyOf: (home) => createHash('sha1').update(home).digest('hex').slice(0, 12),
    log: () => {}, takeoverMs: 60_000, bootAt: 2_000_000,
  })
}
/** What a host keeps of a configure that names `drains`. */
function kept(drains: string[]): string[] {
  const b = book()
  b.configure({ home: HOME, walnutId: 'wid-marina-0001', backup: true, drains })
  return b.drainsFor(HOME) ?? []
}

afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

describe('every name the Mac says it drains reaches its hosts', () => {
  it('the list survives the real configure whole: no name cut, none refused, none twice', () => {
    expect(new Set(MAC_DRAINS).size, 'a name twice in MAC_DRAINS').toBe(MAC_DRAINS.length)
    const got = kept([...MAC_DRAINS])
    expect(MAC_DRAINS.filter((k) => !got.includes(k)), 'names a host does not keep: cut by the cap of leader-core.ts drainsOf, or not a name it takes').toEqual([])
    expect(got).toHaveLength(MAC_DRAINS.length)
  })

  it('the list is no longer than the cap, read from the book itself; past the cap the last names sent are the ones cut', () => {
    const many = Array.from({ length: MAC_DRAINS.length + 40 }, (_, i) => `kind-${String(i).padStart(3, '0')}`)
    const cap = kept(many).length
    // The book does cap: without one this guard guards nothing.
    expect(cap).toBeLessThan(many.length)
    expect(MAC_DRAINS.length, `MAC_DRAINS has ${MAC_DRAINS.length} names and a host keeps ${cap}: raise the cap in leader-core.ts drainsOf with the name you add`).toBeLessThanOrEqual(cap)
    // A list one name too long loses the last name sent, silently: what this guard is for.
    const over = [...many.slice(0, cap), 'one-too-many']
    expect(kept(over)).not.toContain('one-too-many')
    expect(kept(over)).toHaveLength(cap)
  })
})
