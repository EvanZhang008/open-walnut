/**
 * A task kept local (any sync_hold) keeps its threads to itself: the open threads of the tasks below a lead that its list names
 * (src/core/org/threads-held.ts, via thread-popup.ts openBelow) leave out every thread of such a task, a grandchild's too: no title,
 * line, id or task title, at the start of a session, in the note of what changed, and in the answer of an open (othersToJoin). A
 * plain task below is named as before. Invented garden data.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-held-private'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { openNodeThread } from '../../../src/core/org/threads-store.js'
import { heldKeyOf, othersToJoin, resetThreadsHeldCacheForTests, threadsHeldChangeText, threadsHeldFor, threadsHeldText } from '../../../src/core/org/threads-held.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'

type Any = any
const HOLD = { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' }
/** A hold the check has not judged yet counts the same. */
const UNJUDGED = { target: 'local', state: 'checking', by: 'walnut', at: '2026-12-20T00:00:00.000Z' }

describe('the tasks below a lead, one of them kept local', () => {
  let lead = '', plain = '', secret = '', deep = '', unjudged = ''
  const task = async (title: string, parent?: string, hold?: object) => {
    const id = (await addTask({ title, project: 'Garden', ...(parent ? { parent_task_id: parent } : {}) })).task.id
    await updateTaskRaw(id, { threads_on: true, ...(hold ? { sync_hold: hold } : {}) } as never, { source: 'test' })
    return id
  }
  const open = (on: string, title: string) => openNodeThread(on, { title, text: `${title}: measured.`, from: 'node', state: 'working' } as never, `task:${on}`)
  const SECRET = ['Rose bed', 'Under the roses', 'Buried key', 'Quiet corner', 'Hidden hedge', 'Not judged yet']

  beforeAll(async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
    lead = await task('Mend the fence')
    await updateTaskRaw(lead, { org_role: 'lead' } as never, { source: 'test' })
    plain = await task('Cut the rails', lead)
    secret = await task('Rose bed', lead, HOLD)
    deep = await task('Quiet corner', plain, HOLD)
    unjudged = await task('Hidden hedge', lead, UNJUDGED)
    await open(plain, 'Rail wood'); await open(secret, 'Under the roses'); await open(deep, 'Buried key'); await open(unjudged, 'Not judged yet')
  }, 60_000)

  const leaks = (text: string) => [...SECRET, secret, deep, unjudged].filter((w) => text.includes(w))

  it('names the plain task\'s thread, and nothing of the kept ones, in the whole list, the change note and the answer of an open', async () => {
    resetThreadsHeldCacheForTests()
    const first = (await threadsHeldFor(await getTask(lead) as Any))!, text = threadsHeldText(first)!
    expect(text).toContain('"Rail wood"')
    expect(leaks(text)).toEqual([])
    // New threads on both: the note of what changed names the plain one alone.
    await open(plain, 'Rail paint'); await open(secret, 'Thorns'); await open(deep, 'Second key')
    resetThreadsHeldCacheForTests()
    const next = (await threadsHeldFor(await getTask(lead) as Any))!, note = threadsHeldChangeText(next, heldKeyOf(first), new Date(Date.now() - 60_000).toISOString()) ?? threadsHeldText(next)!
    expect(note).toContain('"Rail paint"')
    expect(leaks(note).concat(['Thorns', 'Second key'].filter((w) => note.includes(w)))).toEqual([])
    resetThreadsHeldCacheForTests()
    const joins = JSON.stringify(await othersToJoin(lead))
    expect(joins).toContain('Rail paint')
    expect(leaks(joins).concat(['Thorns', 'Second key'].filter((w) => joins.includes(w)))).toEqual([])
  })

  it('a task made local later drops out at the next read of the list', async () => {
    resetThreadsHeldCacheForTests()
    expect(threadsHeldText((await threadsHeldFor(await getTask(lead) as Any))!)).toContain('"Rail wood"')
    await updateTaskRaw(plain, { sync_hold: HOLD } as never, { source: 'test' })
    resetThreadsHeldCacheForTests()
    // The lead holds no open thread of its own, and none below is named now: no list at all.
    const held = await threadsHeldFor(await getTask(lead) as Any), text = held ? threadsHeldText(held) ?? '' : ''
    expect(text).not.toContain('Rail wood')
    expect(JSON.stringify(await othersToJoin(lead))).not.toContain('Rail wood')
  })
})
