/**
 * Which task made a link, by record (src/core/link-record.ts): a command of the task's session that
 * created a review is written down at that moment, stays after the session's list drops the link, and
 * a search for the link or its id names that task; a task that only holds or mentions it is never its
 * maker, and a link nobody was seen making has none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-link-record'))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetForTesting, addTask, getTask, updateTask } from '../../src/core/task-manager.js'
import { closeDb } from '../../src/core/task-db.js'
import { addLinkTags, linksAsked, tagLinksFromReportField, tagLinksInText, tagMadeLink } from '../../src/core/link-tags-apply.js'
import { LINK_RECORD_MAX, findLinks, isLinkAsked, linkQuery, recordLinks } from '../../src/core/link-record.js'
import { openNodeThread } from '../../src/core/org/threads-store.js'
import { DEFAULT_LINK_PATTERNS } from '../../src/core/link-tags.js'

const PR = 'https://github.com/acme/shop/pull/57'
const REVIEW = 'https://review.acme.dev/reviews/CR-1042'

async function freshHome(): Promise<void> {
  if (!WALNUT_HOME.includes('walnut-link-record')) throw new Error(`refusing to run against ${WALNUT_HOME}`)
  closeDb()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _resetForTesting()
}
beforeEach(freshHome)
afterEach(freshHome)

const make = async (title: string, tags?: string[]) => (await addTask({ title, project: 'Local', source: 'local', ...(tags ? { tags } : {}) } as never)).task

describe('the record on a task', () => {
  it('keeps a link its session made after the list drops it, and when no place is free', async () => {
    const task = await make('One order per checkout', ['doc:https://docs.example.com/1', 'doc:https://docs.example.com/2', 'doc:https://docs.example.com/3'])
    await addLinkTags(task.id, [`cr:${REVIEW}`], 'session-command', undefined, { made: true })
    expect((await getTask(task.id)).tags).not.toContain(`cr:${REVIEW}`)
    expect((await getTask(task.id)).link_record).toContainEqual(expect.objectContaining({ target: REVIEW, key: 'cr', how: 'made' }))

    const other = await make('Garden plan')
    await addLinkTags(other.id, [`pr:${PR}`], 'session-command', undefined, { made: true })
    await tagLinksFromReportField(other.id, '- plan: /work/shop/plan.md (Garden plan)')
    const after = await getTask(other.id)
    expect(after.tags).toEqual(['plan:/work/shop/plan.md'])
    expect(after.link_record?.map((r) => [r.target, r.how])).toEqual([[PR, 'made'], ['/work/shop/plan.md', 'linked']])
  })

  it('a pasted link is linked, never made, and leaves when a person takes it off; a made one stays', async () => {
    const task = await make('Garden plan')
    await tagLinksInText(task.id, `see ${PR}`, 'send:ui')
    expect((await getTask(task.id)).link_record).toEqual([expect.objectContaining({ target: PR, how: 'linked', by: 'agent' })])
    await updateTask(task.id, { remove_tags: [`pr:${PR}`] })
    expect((await getTask(task.id)).link_record).toBeUndefined()
    await tagMadeLink(task.id, PR, 'commit-pr')
    await updateTask(task.id, { set_tags: [] })
    expect((await getTask(task.id)).link_record).toEqual([expect.objectContaining({ target: PR, how: 'made' })])
  })

  it('a link that was here before the record began is kept when a session\'s list drops it', async () => {
    const task = await make('Weekly release', [`pr:${PR}`])
    await updateTask(task.id, { remove_link_tags: [`pr:${PR}`] })
    expect((await getTask(task.id)).link_record).toEqual([{ target: PR, key: 'pr', how: 'linked', by: 'agent' }])
  })

  it('made has the time the session said, and the same link made again writes nothing', async () => {
    const task = await make('Garden plan')
    const made = { made: true, madeAt: '2026-01-05T10:00:00.000Z' }
    await addLinkTags(task.id, [`pr:${PR}`], 'session-command', undefined, made)
    const first = await getTask(task.id)
    expect(first.link_record).toEqual([{ target: PR, key: 'pr', how: 'made', at: made.madeAt }])
    await addLinkTags(task.id, [`pr:${PR}`], 'session-command', undefined, { ...made, madeAt: '2026-01-06T10:00:00.000Z' })
    expect((await getTask(task.id)).updated_at).toBe(first.updated_at)
  })

  it('made is written over linked, a link keeps its first time, and the oldest linked go past the cap', () => {
    const a = recordLinks(undefined, [`pr:${PR}`], 'linked', '2026-01-01T00:00:00Z', 'user')
    expect(recordLinks(a, [`pr:${PR}`], 'linked', '2026-01-02T00:00:00Z')).toBe(a)
    const b = recordLinks(a, [`pr:${PR}`], 'made', '2026-01-03T00:00:00Z')
    expect(b).toEqual([{ target: PR, key: 'pr', how: 'made', at: '2026-01-03T00:00:00Z' }])
    const many = recordLinks(b, Array.from({ length: LINK_RECORD_MAX }, (_, i) => `doc:https://docs.example.com/${i}`), 'linked', '2026-01-04T00:00:00Z')
    expect(many).toHaveLength(LINK_RECORD_MAX)
    expect(many[0]!.target).toBe(PR)
    expect(many[1]!.target).toBe('https://docs.example.com/1')
  })
})

describe('a search for one link', () => {
  it('names the task that made it, and lists apart the ones that only hold it', async () => {
    const maker = await make('One order per checkout')
    const holder = await make('Weekly release', [`cr:${REVIEW}`])
    await addLinkTags(maker.id, [`cr:${REVIEW}`], 'session-command', undefined, { made: true })
    for (const q of [REVIEW, `${REVIEW}/`, 'CR-1042', ' cr-1042 ']) {
      const [found] = (await linksAsked(q))!
      expect(found!.made_by?.id, q).toBe(maker.id)
      expect(found!.linked_on?.map((t) => t.id), q).toEqual([holder.id])
    }
  })

  it('names the open thread whose work the maker does, on its lead', async () => {
    const lead = await make('Checkout lead')
    const maker = await make('One order per checkout')
    await updateTask(maker.id, { parent_task_id: lead.id })
    const thread = await openNodeThread(lead.id, { title: 'Two orders from one checkout', from: 'node', state: 'working', text: 'A checkout pressed twice places two orders.', tasks: [maker.id] } as never, 'node' as never)
    await addLinkTags(maker.id, [`cr:${REVIEW}`], 'session-command', undefined, { made: true })
    expect((await linksAsked('CR-1042'))![0]!.threads).toEqual([{ id: thread.id, title: 'Two orders from one checkout', node: lead.id }])
  })

  it('says there is no record rather than guess, and stays out of any other search', async () => {
    await make('Page speed, same file as CR-0977', ['cr:https://review.acme.dev/reviews/CR-0977'])
    expect((await linksAsked('CR-0977'))![0]!.made_by).toBeNull()
    expect(await linksAsked('CR-4040')).toEqual([])
    expect(await linksAsked('what about CR-0977')).toBeUndefined()
    expect(await linksAsked('checkout')).toBeUndefined()
  })

  it('the first to make it is its maker; a later one that posted a revision is beside it', () => {
    const rec = (at: string) => [{ target: REVIEW, key: 'cr', how: 'made' as const, at }]
    const [f] = findLinks([{ id: 'b', title: 'B', link_record: rec('2026-02-02T00:00:00Z') }, { id: 'a', title: 'A', link_record: rec('2026-02-01T00:00:00Z') }], { id: 'cr-1042', needle: 'cr-1042' })
    expect(f!.made_by?.id).toBe('a')
    expect(f!.also_changed_by?.map((t) => t.id)).toEqual(['b'])
  })

  const asked = (target: string, q: string) => { const query = linkQuery(q, DEFAULT_LINK_PATTERNS); return !!query && isLinkAsked(target, query) }

  it('reads a pull request by its page, its short id and its owner, however long the name', () => {
    const long = 'https://github.com/Acme/checkout-service/pull/57'
    for (const q of [long, `${long}/files`, long.toLowerCase(), 'checkout-service#57', 'acme/checkout-service#57']) expect(asked(long, q), q).toBe(true)
    for (const q of ['service#57', 'other/checkout-service#57', 'checkout-service#5', 'checkout-service#570']) expect(asked(long, q), q).toBe(false)
    expect(asked('https://acme.atlassian.net/browse/WINDOWBOXPLANTS-1234', 'windowboxplants-1234')).toBe(true)
    expect(asked('https://acme.atlassian.net/browse/WINDOWBOXPLANTS-1234', 'WINDOWBOXPLANTS-123')).toBe(false)
  })

  it('one link written in two letter cases is one', () => {
    const f = findLinks([
      { id: 'a', title: 'A', tags: ['pr:https://github.com/Acme/App/pull/7'] },
      { id: 'b', title: 'B', link_record: [{ target: 'https://github.com/acme/app/pull/7', key: 'pr', how: 'made', at: '2026-02-01T00:00:00Z' }] },
    ], linkQuery('app#7', DEFAULT_LINK_PATTERNS)!)
    expect(f.map((x) => [x.made_by?.id, x.linked_on?.map((t) => t.id)])).toEqual([['b', ['a']]])
  })

  it('reads a commit by its page or hash, short or whole', () => {
    const short = 'https://github.com/acme/app/commit/1a2b3c4'
    const whole = `${short}${'d'.repeat(33)}`
    for (const q of [short, whole, '1a2b3c4', `1a2b3c4${'d'.repeat(33)}`, 'app@1a2b3c4', 'acme/app@1a2b3c4']) {
      expect(asked(short, q), q).toBe(true)
      expect(asked(whole, q), q).toBe(true)
    }
    for (const q of ['1a2b3c5', 'shop@1a2b3c4', '1234567']) expect(asked(short, q), q).toBe(false)
    const [f, ...more] = findLinks([
      { id: 'a', title: 'A', link_record: [{ target: short, key: 'commit', how: 'made', at: '2026-02-01T00:00:00Z' }] },
      { id: 'b', title: 'B', tags: [`commit:${whole}`] },
    ], linkQuery('1a2b3c4', DEFAULT_LINK_PATTERNS)!)
    expect(more).toEqual([])
    expect([f!.made_by?.id, f!.linked_on?.map((t) => t.id)]).toEqual(['a', ['b']])
  })

  it('answers from ten thousand tasks without parsing every link', () => {
    const tasks = Array.from({ length: 10_000 }, (_, i) => ({ id: `t${i}`, title: `T${i}`, tags: [`pr:https://github.com/acme/app/pull/${i}`, `doc:https://docs.example.com/d/${i}`, `plan:/work/${i}/plan.md`] }))
    const parse = vi.spyOn(globalThis, 'URL')
    try {
      expect(findLinks(tasks, linkQuery('app#9999', DEFAULT_LINK_PATTERNS)!)[0]!.linked_on?.map((t) => t.id)).toEqual(['t9999'])
      expect(parse.mock.calls.length).toBeLessThan(50)
    } finally { parse.mockRestore() }
  })
})
