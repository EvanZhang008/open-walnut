/**
 * GET /api/sessions/:sessionId/held-notes lists every item held for a session's next message
 * (src/core/sessions/held-notes-list.ts, experiment held_notes_visible). 2026-12-10: eight notes
 * for a task sat held 11 to 22 hours, seen by nobody, because no chat showed what was held.
 *
 * - each kind of held item gives an entry with a plain title, its sender and its time: a quiet
 *   note of a script, of a session (the sending task's title) and of Walnut, a threads-below
 *   batch, riding notices, a topic's lines, a sender's tell, and the plain keys (a subtask's
 *   completion, a request past its deadline);
 * - a quiet note with a message id says why it waits;
 * - nothing held: an empty list;
 * - the class: every module in src/ that holds an item is one this test holds through, so a new
 *   kind of held item fails here until the list is checked to show it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-session-held-notes'))
vi.mock('../../../src/core/peers/sender-name.js', () => ({
  senderTitleOf: async (r: { taskId?: string | null } | null) => (r?.taskId === 'task-lead' ? 'Lead: fleet cost cut' : ''),
}))

import { holdQuietNote } from '../../../src/core/sessions/quiet-notes.js'
import { _clearHeldNotices, holdFoldedNotice, holdNotice } from '../../../src/core/sessions/held-notices.js'
import { DROP_TELL_KEY } from '../../../src/core/sessions/held-notices-store.js'
import { holdRidingNotice } from '../../../src/core/sessions/wake-policy.js'
import { holdBelowNotice } from '../../../src/core/org/thread-below-notice.js'
import { buildWalnutMessage, buildWalnutNote } from '../../../src/core/peers/walnut-message-tag.js'
import { renderFoldedTopic } from '../../../src/core/topics/topic-text.js'
import { sessionHeldNotesRouter } from '../../../src/web/routes/session-held-notes.js'

const SID = 'sess-target-1'
const T0 = Date.parse('2026-12-10T04:22:00Z')

function app() {
  const a = express()
  a.use('/api/sessions', sessionHeldNotesRouter)
  return a
}

beforeEach(() => { _clearHeldNotices() })

describe('GET /api/sessions/:id/held-notes', () => {
  it('nothing held: an empty list', async () => {
    const res = await request(app()).get(`/api/sessions/${SID}/held-notes`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ count: 0, notes: [] })
  })

  it('lists every kind of held item with its title, sender and time, oldest first', async () => {
    await holdQuietNote(SID, { key: 'automation: CRON - Monitor Slack@dev-host', label: 'automation: CRON - Monitor Slack (on dev-host, not your user)' },
      { at: T0, title: 'Alex: tomorrow 9am Efficiency Offsite, first session on capacity', text: 'Digest line one.\nMore words.', mid: 'm-script-1', by: 'script' })
    await holdQuietNote(SID, { key: 'sess-lead', label: 'Lead: fleet cost cut [abcd1234]' },
      { at: T0 + 60_000, text: 'Sam wrote the handover note in DOC-1234\nsecond line', mid: 'm-session-1', by: 'session', from: 'sess-lead', whole: true, fromTask: 'task-lead' })
    await holdQuietNote(SID, { key: 'Walnut (title-topic)@dev-host', label: 'Walnut (title-topic) (on dev-host, not your user)' },
      { at: T0 + 120_000, title: 'The task title changed', text: 'Its title is now X.', mid: 'm-walnut-1', by: 'walnut' })
    await holdRidingNotice(SID, buildWalnutNote('Child task moved to In progress.'), T0 + 180_000)
    await holdBelowNotice(SID, { messageId: 'msg-below-1', at: T0 + 240_000, taskId: 'task-child', taskTitle: 'Child task', threadId: 'th-1', threadTitle: 'Budget', words: 'Please cut the build fleet by half.', rule: { afterMs: 3_600_000, count: 10 } })
    await holdFoldedNotice(SID, 'topic:tp-1', { at: T0 + 300_000, lines: ['Alice: the offsite moved to 10am'], topic: 'tp-1' },
      (parts, dropped) => renderFoldedTopic({ id: 'tp-1', title: 'Offsite' }, parts, dropped))
    await holdFoldedNotice(SID, DROP_TELL_KEY, { at: T0 + 360_000, text: buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut' }, body: 'A note you sent is not delivered yet.\nDetails.' }), whole: true, told: [], minutes: 60 },
      (parts) => parts.map((p) => p.text).join('\n\n'))
    await holdNotice(SID, 'subtask-completed:task-child', buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut' }, body: 'Subtask "Child task" completed.' }), { now: T0 + 420_000 })
    await holdNotice(SID, 'request-timeout:rq-1', buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut' }, body: '> Request rq-1 is past its deadline.' }), { now: T0 + 480_000, whileOpen: ['rq-1'] })

    const res = await request(app()).get(`/api/sessions/${SID}/held-notes`)
    expect(res.status).toBe(200)
    const notes = res.body.notes as Array<{ key: string; title: string; from: string; by: string; at: string; why?: string; mid?: string }>
    expect(res.body.count).toBe(9)
    expect(notes.map((n) => [n.title, n.from, n.by])).toEqual([
      ['Alex: tomorrow 9am Efficiency Offsite, first session on capacity', 'CRON - Monitor Slack', 'script'],
      ['Sam wrote the handover note in DOC-1234', 'Lead: fleet cost cut', 'session'],
      ['The task title changed', 'Walnut (title-topic)', 'walnut'],
      ['Child task moved to In progress.', 'Walnut', 'walnut'],
      ['Child task (task-child) · thread th-1 "Budget"', 'Your message on a thread below', 'walnut'],
      ['Alice: the offsite moved to 10am', 'Topic: Offsite', 'walnut'],
      ['A note you sent is not delivered yet.', 'Walnut', 'walnut'],
      ['Subtask "Child task" completed.', 'Walnut', 'walnut'],
      ['Request rq-1 is past its deadline.', 'Walnut', 'walnut'],
    ])
    expect(notes[0].at).toBe('2026-12-10T04:22:00.000Z')
    expect(notes[0].mid).toBe('m-script-1')
    expect(notes[0].why).toMatch(/rides its target's next message/)
    for (const n of notes) expect(n.why).toBeTruthy()
  })

  it('every module in src/ that holds an item is a kind this test lists', () => {
    const root = path.resolve(__dirname, '../../../src')
    const holders = new Set<string>()
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (p.endsWith('.ts') && /\b(?:holdNotice|holdFoldedNotice)(?:<[^>]*>)?\(/.test(fs.readFileSync(p, 'utf8'))) holders.add(path.relative(root, p))
      }
    }
    walk(root)
    holders.delete('core/sessions/held-notices.ts')
    // Each is held above: quiet notes (quiet-notes), riding notices (wake-policy), threads below,
    // topic lines (topic-delivery), a sender's tell (held-notices-sweep), the plain keys
    // (subtask-notices, session-request-notify, topic-replies: a plain envelope key like the two above).
    expect([...holders].sort()).toEqual([
      'core/org/thread-below-notice.ts',
      'core/sessions/held-notices-sweep.ts',
      'core/sessions/quiet-notes.ts',
      'core/sessions/session-request-notify.ts',
      'core/sessions/subtask-notices.ts',
      'core/sessions/wake-policy.ts',
      'core/topics/topic-delivery.ts',
      'core/topics/topic-replies.ts',
    ])
  })
})
