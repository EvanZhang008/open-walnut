/**
 * The id a host promised for a thread opened while the leader was away belongs to one open of one
 * task. What that open sets off (a status pass over every waiting task) runs in its context, so
 * another task's question that opens a thread there must get an id of its own.
 */
import { describe, expect, it } from 'vitest'
import { idToOpenUnder, openingUnder } from '../../../src/core/org/held-thread-open.js'

const ID = 'th-aaaaaaaaaaaa'

describe('the id promised to a thread opened away', () => {
  it('is its task\'s alone, in a timer the open started too, and is given once', async () => {
    let later: Promise<Array<string | undefined>> = Promise.resolve([])
    await openingUnder('task-a', ID, async () => {
      expect(idToOpenUnder('task-a', [])).toBe(ID)
      expect(idToOpenUnder('task-b', []), 'another task').toBeUndefined()
      later = new Promise((done) => setTimeout(() => done([idToOpenUnder('task-b', []), idToOpenUnder('task-a', [{ id: ID }])]), 0))
    })
    expect(await later, 'another task, and a second question of the same task').toEqual([undefined, undefined])
  })

  it('outside such an open, or with no id given, the store makes its own', async () => {
    expect(idToOpenUnder('task-a', [])).toBeUndefined()
    await openingUnder('task-a', undefined, async () => { expect(idToOpenUnder('task-a', [])).toBeUndefined() })
  })
})
