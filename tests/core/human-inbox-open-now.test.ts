/**
 * A look at the open letters before a write (openLettersNow): it sees every letter whose send was already
 * asked for, and every look at one version of the inbox gets one shared, frozen list. A completed task
 * looks three times; each look made the whole inbox afresh.
 *
 * Real letter store in an isolated tmpdir.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-inbox-open-now'))

import { WALNUT_HOME } from '../../src/constants.js'
import { listLetters, openLettersNow, sendLetter, setArchived } from '../../src/core/human-inbox/store.js'

const send = (n: number) => sendLetter({ subject: `Letter ${n}`, type: 'review', markdown: `# Report ${n}\nPlease look.`, sender: { sessionId: `sess-${n}`, host: 'workstation', taskId: `task-${n}` } })

beforeAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); await fs.mkdir(WALNUT_HOME, { recursive: true }) })
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('openLettersNow', () => {
  it('lists what listLetters lists, with a send already asked for', async () => {
    const first = await send(1)
    const [second, open] = await Promise.all([send(2), Promise.resolve().then(async () => { await vi.waitFor(async () => { expect((await openLettersNow()).length).toBe(2) }); return openLettersNow() })])
    expect(open.map((l) => l.id).sort()).toEqual([first.id, second.id].sort())
    expect(open).toEqual((await listLetters({ archived: false })).letters)
    await setArchived(first.id, true)
    expect((await openLettersNow()).map((l) => l.id)).toEqual([second.id])
  })

  it('waits for a write in the queue: an archive asked for just before is seen', async () => {
    const third = await send(3)
    const archiving = setArchived(third.id, true)
    const open = await openLettersNow()
    await archiving
    // Asked in this order, so the look came after the archive.
    expect(open.map((l) => l.id)).not.toContain(third.id)
  })

  it('gives every look at one version the same frozen list', async () => {
    // Past the moment a file just written may still change with the same time stamp (utils/json-kept.ts).
    await vi.waitFor(async () => { expect(await openLettersNow()).toBe(await openLettersNow()) }, { timeout: 10_000 })
    const open = await openLettersNow()
    expect(Object.isFrozen(open)).toBe(true)
    expect(open.every((l) => Object.isFrozen(l) && Object.isFrozen(l.sender))).toBe(true)
  })
})

/** Each lists the open letters afresh (926 of them on a busy inbox): with why it needs its own copies. */
const OWN_COPIES: Record<string, string> = {
  'src/core/human-inbox/store.ts': 'the list itself',
  'src/core/human-inbox/letter-threads.ts': 'a sweep on a clock, which hands each letter on to be synced',
  'src/core/human-inbox/triage-quota.ts': 'its answer goes out with the unread count',
  'src/core/org/morning-report.ts': 'once a report, which it is built from',
  'src/core/org/thread-answers.ts': 'reads the archive beside it, for one answer',
  'src/core/org/thread-supersede.ts': 'one ask that replaces others',
  'src/core/sessions/hold-places.ts': 'reads the archive beside it, when a hold is judged',
}

describe('a look at the open letters', () => {
  it('goes through openLettersNow or openLettersShared, or says why it takes copies', async () => {
    const root = path.resolve(import.meta.dirname, '../..')
    const files = (await fs.readdir(path.join(root, 'src/core'), { recursive: true })).filter((f) => f.endsWith('.ts'))
    const asks: string[] = []
    for (const f of files) {
      const name = `src/core/${f.split(path.sep).join('/')}`
      if ((await fs.readFile(path.join(root, name), 'utf8')).match(/listLetters\((?:\{ archived: false \})?\)/)) asks.push(name)
    }
    expect(asks.sort()).toEqual(Object.keys(OWN_COPIES).sort())
  })
})
