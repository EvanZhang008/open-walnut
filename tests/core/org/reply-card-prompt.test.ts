/**
 * The `threads` hint on each of his messages and the card line (experiment threads_reply_tag): off, it
 * names no tag; on, it gives the line with the thread's id filled in. And the always-loaded prompt of
 * Main and a lead stays within its caps with every sentence of the Threads rules in it (what those rules
 * say: thread-one-tag-size.test.ts).
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-card-prompt'))
process.env.WALNUT_FLEET_PROMPT_REFRESH = '0'

import { WALNUT_HOME } from '../../../src/constants.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setBriefOff } from '../../../src/core/org/brief-off.js'
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { AGENT_OPENS_TAG_RULE, REQUEST_RULE } from '../../../src/core/org/thread-rules.js'
import { cardTagLine, readCardTags } from '../../../src/lib/card-tag.js'
import { PROMPT_BUDGETS, promptBlock } from '../../../src/core/sessions/prompt-blocks.js'
import { composeRolePrompt, seedFixtureHome } from '../../helpers/prompt-size-fixture.js'

const NAMES_THE_TAG = /walnut-card/

beforeAll(async () => { await seedFixtureHome(WALNUT_HOME) })
afterEach(() => { setThreadsKept(false); setReplyTag(false); setOneMatter(false); setReplyIsCard(false); setRequestResponse(false); setThreadsRequests(false); setBriefOff(false) })

describe('off: the hint does not name the card line', () => {
  it('the threads hint is today\'s text', () => {
    const s: ThreadHintState = { threadId: 'th-aaaaaa02', title: 'ok, now order', created: true, followUp: false, duplicate: false, open: [], closed: [] }
    for (const kept of [false, true]) {
      setThreadsKept(kept)
      expect(threadHintText(s)).not.toMatch(NAMES_THE_TAG)
      expect(threadHintText({ ...s, card: false })).toBe(threadHintText(s))
    }
  })
})

describe('on: the hint gives the card line that ends the reply', () => {
  it('the hint gives the line with the thread\'s id filled in, after today\'s words', () => {
    const s: ThreadHintState = { threadId: 'th-aaaaaa02', title: 'Spring seed order', created: false, followUp: true, duplicate: false, open: [], closed: [] }
    setThreadsKept(true)
    const today = threadHintText(s)
    const asked = threadHintText({ ...s, card: true })
    expect(asked).toBe(`${today} End your reply with: ${cardTagLine('th-aaaaaa02')} (reply state: wip, snoozed, done).`)
    // The line it gives is one Walnut reads.
    expect(readCardTags(`Done.\n${cardTagLine('th-aaaaaa02')}`).cards).toEqual([{ thread: 'th-aaaaaa02', state: 'answered' }])
    expect(asked.length - today.length).toBeLessThan(130)
  })

  // 2026-11-25, a real session on an isolated server: "filed as new thread th-.... Give it a short
  // title (thread_update). End your reply with: <walnut-card .../>" asked for the title twice, by
  // two ways. With the line asked, a thread with no title of its own gets it in the line.
  describe('a thread with no title of its own: the title rides the line, never a thread_update beside it', () => {
    const fresh: ThreadHintState = { threadId: 'th-aaaaaa02', title: 'ok, now order the seeds', created: true, followUp: false, duplicate: false, open: [], closed: [], card: true, untitled: true }
    const open = [{ id: 'th-aaaaaa01', title: 'Orchard fence', state: 'answered' as const }, { id: 'th-aaaaaa03', title: 'Shed colour', state: 'working' as const }]

    it.each([[false], [true]])('a new thread, threads kept by Walnut %s: one instruction, in the line', (kept) => {
      setThreadsKept(kept)
      const text = threadHintText(fresh)
      expect(text).toBe('filed as new thread th-aaaaaa02. End your reply with: <walnut-card thread="th-aaaaaa02" state="done" title="..."/> (reply state: wip, snoozed, done; title: a short one of your own).')
      expect(text).not.toMatch(/thread_update|Give it a short title/)
      // Filled in, it is a line Walnut reads, title and all.
      expect(readCardTags('Done.\n<walnut-card thread="th-aaaaaa02" state="working" title="Spring seed order"/>')).toMatchObject({ errors: [], cards: [{ thread: 'th-aaaaaa02', state: 'working', title: 'Spring seed order' }] })
      // What it costs a message over today's words for the same thread.
      const today = threadHintText({ ...fresh, card: false })
      expect(Buffer.byteLength(text) - Buffer.byteLength(today)).toBeLessThanOrEqual(kept ? 170 : 130)
    })

    // The merge is a call (a card line's merge= merges nothing): said once, after the line.
    it.each([[false], [true]])('a new thread beside open ones, threads kept by Walnut %s: the title in the line, the merge its call', (kept) => {
      setThreadsKept(kept)
      const text = threadHintText({ ...fresh, open })
      expect(text).toBe('filed as new thread th-aaaaaa02. Open: th-aaaaaa01 "Orchard fence"; th-aaaaaa03 "Shed colour". '
        + 'End your reply with: <walnut-card thread="th-aaaaaa02" state="done" title="..."/> (reply state: wip, snoozed, done; title: a short one of your own). '
        + 'Same subject as an open one: thread_update {"id":"th-aaaaaa02","merge_into":"th-..."} instead.')
      expect(text).not.toMatch(/give it a short title/i)
      expect(text.match(/thread_update/g)).toHaveLength(1)
      const today = threadHintText({ ...fresh, open, card: false })
      expect(Buffer.byteLength(text) - Buffer.byteLength(today)).toBeLessThanOrEqual(kept ? 220 : 195)
    })

    it('a follow-up in a thread that still has none asks for it the same way, and one that has a title does not', () => {
      setThreadsKept(true)
      const follow = { ...fresh, created: false, followUp: true }
      expect(threadHintText(follow)).toBe('a follow-up in thread th-aaaaaa02 "ok, now order the seeds", filed there. End your reply with: <walnut-card thread="th-aaaaaa02" state="done" title="..."/> (reply state: wip, snoozed, done; title: a short one of your own).')
      const { untitled: _, ...titled } = follow
      expect(threadHintText(titled)).not.toContain('title=')
    })

    // Without `request="new"` the line named the thread and left his Request with no title, which it then shows none of.
    it('with Requests on, the same title opens his Request too', () => {
      setReplyTag(true); setOneMatter(true); setReplyIsCard(true); setThreadsRequests(true); setRequestResponse(true)
      expect(threadHintText(fresh)).toContain('state="done" request="new" title="..."/>')
      const read = readCardTags('Done.\n<walnut-card thread="th-aaaaaa02" state="done" request="new" title="Spring seed order"/>', { request: true })
      expect(read.errors).toEqual([])
      expect(read.cards[0]).toMatchObject({ request: 'new', requestTitle: 'Spring seed order' })
      const { untitled: _, ...titled } = { ...fresh, created: false, followUp: true }
      expect(threadHintText(titled)).not.toContain('request=')
    })

    it('no line asked: the mark changes nothing, the words are today\'s', () => {
      for (const kept of [false, true]) {
        setThreadsKept(kept)
        const { card: _c, untitled: _u, ...plainHint } = { ...fresh, open }
        expect(threadHintText({ ...plainHint, untitled: true })).toBe(threadHintText(plainHint))
        expect(threadHintText({ ...plainHint, untitled: true })).toMatch(/thread_update merge_into/)
      }
    })
  })
})

describe('the always-loaded prompt stays within its caps with the Threads rules in it', () => {
  it.each(['main', 'lead'] as const)('%s: the role block within its cap, the prompt within its budget', async (role) => {
    // Every gated sentence of the rules in force: the longest form.
    setThreadsKept(true); setReplyTag(true); setOneMatter(true); setReplyIsCard(true); setThreadsRequests(true); setRequestResponse(true)
    for (const off of [false, true]) {
      setBriefOff(off)
      const p = await composeRolePrompt(role)
      expect(p.text).toContain(AGENT_OPENS_TAG_RULE)
      expect(p.text).toContain(REQUEST_RULE)
      for (const b of p.blocks) expect(b.chars, `${role}: block ${b.id}`).toBeLessThanOrEqual(promptBlock(b.id).cap)
      expect(p.chars, role).toBeLessThanOrEqual(PROMPT_BUDGETS[role])
    }
  })
})
