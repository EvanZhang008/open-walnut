/**
 * A read of one letter makes only that letter (store.ts readLetterRecord), never the whole index
 * afresh. 2026-12-07, the Mac: getLetter and statLetterBody rebuilt all 806 letters to find one,
 * about 370 of 820 whole-index rebuilds in 21 minutes, most from the status sync's sign-in scan.
 * The class: any read path of the store that rebuilds the index to pick out one id.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-inbox-letter-by-id'))

import { WALNUT_HOME } from '../../src/constants.js'
import { getLetter, listLetters, openLettersShared, sendLetter, setArchived, statLetterBody } from '../../src/core/human-inbox/store.js'
import { normalizeStore } from '../../src/core/human-inbox/normalize.js'

/** The shared list once the index is kept: the same object on two reads in a row. */
async function settledList(): Promise<readonly import('../../src/core/human-inbox/types.js').LetterRecord[]> {
  let list: readonly import('../../src/core/human-inbox/types.js').LetterRecord[] = []
  await vi.waitFor(async () => {
    list = await openLettersShared()
    expect(await openLettersShared()).toBe(list)
  }, { timeout: 5_000, interval: 50 })
  return list
}
const STORE = fs.readFileSync(path.join(__dirname, '../../src/core/human-inbox/store.ts'), 'utf8')

describe('one letter read by id', () => {
  it('no read path rebuilds the whole index to pick out one id', () => {
    // Whatever the arrow's parameter is called.
    expect(STORE).not.toMatch(/readStore\([^)]*\)\)\.letters\.(find|some|filter)\(\s*\(?(\w+)\)?\s*=>\s*\2\.id\s*===/)
    expect(STORE).not.toMatch(/const \{ letters \} = await readStore\([^)]*\);\s*const \w+ = letters\.(find|some|filter)\(\s*\(?(\w+)\)?\s*=>\s*\2\.id\s*===/)
  })

  it('reads the same letter the whole index holds, the first valid one of its id', async () => {
    const a = await sendLetter({ subject: 'First', type: 'review', markdown: 'Body one', sender: { sessionId: 's1', host: 'workstation', taskId: 't1' } })
    const b = await sendLetter({ subject: 'Second', type: 'action_required', markdown: 'Body two', actions: [{ id: 'x', label: 'Yes' }], sender: { sessionId: 's2', host: 'workstation', taskId: 't2' } })
    const file = path.join(WALNUT_HOME, 'human-inbox', 'index.json')
    const raw = JSON.parse(await fsp.readFile(file, 'utf8'))
    // Not letters (dropped), an entry of b's id with a bad subject before it (kept, as normalizeStore
    // keeps it), and a later copy of a: the first of each id is the one read.
    raw.letters.unshift({ id: 'not a letter id' }, null, { id: b.id, subject: 42 })
    raw.letters.push({ ...raw.letters.find((l: { id?: string } | null) => l?.id === a.id), subject: 'Later copy' })
    await fsp.writeFile(file, JSON.stringify(raw))
    const whole = normalizeStore(raw).letters
    for (const id of [a.id, b.id]) {
      const got = await getLetter(id)
      const want = whole.find((l) => l.id === id)!
      expect(got?.subject).toBe(want.subject)
      expect((await statLetterBody(id))?.bytes).toBeGreaterThan(0)
    }
    // Its origin is derived on the read, as the whole index's readers get it.
    expect((await getLetter(a.id))?.origin).toEqual((await listLetters({ archived: false })).letters.find((l) => l.id === a.id)?.origin)
    expect(await getLetter('lt-zzzzzz-000000')).toBeNull()
  })
})

// 2026-12-07, the Mac: the status sync's letter read, its sign-in scan and the same-ask check listed
// the whole inbox about 440 times in 31 minutes, each making all 806 letters afresh. The class: a
// reader that runs on every status pass and rebuilds the inbox when the file has not changed.
describe('the open letters every status pass reads', () => {
  it('are made once per version of the index, the same as listLetters, and frozen', async () => {
    const one = await sendLetter({ subject: 'Pick one', type: 'action_required', markdown: 'Which?', actions: [{ id: 'a', label: 'A' }], sender: { sessionId: 's3', host: 'workstation', taskId: 't3' } })
    // A file written within the last moment is parsed afresh (json-kept.ts RACY_MS): once it is
    // kept, two reads hand out the one list.
    const first = await settledList()
    expect(JSON.parse(JSON.stringify(first))).toEqual(JSON.parse(JSON.stringify((await listLetters({ archived: false })).letters)))
    expect(() => { (first[0] as { subject: string }).subject = 'changed' }).toThrow()
    // A write is a new version: the next read sees it.
    await setArchived(one.id, true)
    const after = await settledList()
    expect(after).not.toBe(first)
    expect(after.some((l) => l.id === one.id)).toBe(false)
  })

  it('no reader of a status pass lists the whole inbox afresh', () => {
    for (const file of ['src/core/user-status-sync.ts', 'src/core/sign-in-ask.ts', 'src/core/same-ask-tree.ts']) {
      expect(fs.readFileSync(path.join(__dirname, '../..', file), 'utf8'), file).not.toMatch(/\blistLetters\s*\(/)
    }
  })
})
