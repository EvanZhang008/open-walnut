/** Who keeps a draft's attachments as boxes of it come, go and are used (components/common/kept-files-keeper.ts). */
import { describe, expect, it } from 'vitest'
import { claimKeptKey, offerKept, releaseKeptKey, takeKeptKey, type FilesBox } from '../../web/src/components/common/kept-files-keeper'

let n = 0
/** A box that claims the key when told it is free, and gives it up when `lets` says so. */
function box(key: string, lets: (used: boolean) => boolean | 'later' = () => true) {
  const b: FilesBox & { keeps: boolean; own: boolean } = {
    id: Symbol(`box ${n++}`), keeps: false, own: false, empty: () => !b.own,
    onFree: () => { b.keeps = claimKeptKey(key, b) },
    give: (used) => { const gives = lets(used); if (gives === true) b.keeps = false; return gives },
  }
  return b
}

describe('one box keeps the attachments of a draft', () => {
  it('the first has them; when it goes, one of the others gets them, and the last leaves none behind', () => {
    const [a, b, c] = [box('k1'), box('k1'), box('k1')]
    for (const x of [a, b, c]) x.keeps = claimKeptKey('k1', x)
    expect([a, b, c].map((x) => x.keeps)).toEqual([true, false, false])
    releaseKeptKey('k1', a.id)
    expect([b, c].map((x) => x.keeps)).toEqual([true, false])
    releaseKeptKey('k1', c.id)
    releaseKeptKey('k1', b.id)
    expect(c.keeps).toBe(false)
    expect(claimKeptKey('k1', box('k1'))).toBe(true)
  })

  it('a box that takes them gives them back when it goes', () => {
    const [a, b] = [box('k2'), box('k2')]
    a.keeps = claimKeptKey('k2', a)
    b.keeps = takeKeptKey('k2', b, false)
    expect([a.keeps, b.keeps]).toEqual([false, true])
    releaseKeptKey('k2', b.id)
    expect(a.keeps).toBe(true)
  })

  it('a keeper he types in gives nothing to a box only drawn, and all to the one he uses', () => {
    const a = box('k3', (used) => used), b = box('k3')
    a.keeps = claimKeptKey('k3', a)
    expect([takeKeptKey('k3', b, false), a.keeps]).toEqual([false, true])
    expect([takeKeptKey('k3', b, true), a.keeps]).toEqual([true, false])
  })

  it('one still on its way up goes to the box that asked once it is there, and to none that has gone', () => {
    let up = true
    const [a, b, c] = [box('k4', () => (up ? 'later' : true)), box('k4'), box('k4')]
    a.keeps = claimKeptKey('k4', a)
    expect([takeKeptKey('k4', b, false), a.keeps]).toEqual([false, true])
    up = false
    offerKept('k4', a.id)
    expect([a.keeps, b.keeps]).toEqual([false, true])
    up = true
    a.keeps = takeKeptKey('k4', a, true)
    expect(takeKeptKey('k4', c, false)).toBe(false)
    releaseKeptKey('k4', c.id)
    up = false
    offerKept('k4', a.id)
    expect([a.keeps, c.keeps]).toEqual([true, false])
  })

  it('as the upload ends they go by where he is now: not from under his caret, whatever box he looked into, nor to one with a picture of its own', () => {
    let up = true, caret = false
    const [a, b] = [box('k5', (used) => (!used && caret ? false : up ? 'later' : true)), box('k5')]
    a.keeps = claimKeptKey('k5', a)
    expect(takeKeptKey('k5', b, true)).toBe(false)
    up = false; caret = true
    offerKept('k5', a.id)
    expect([a.keeps, b.keeps]).toEqual([true, false])
    up = true; caret = false
    expect(takeKeptKey('k5', b, true)).toBe(false)
    up = false; b.own = true
    offerKept('k5', a.id)
    expect([a.keeps, b.keeps]).toEqual([true, false])
  })
})
