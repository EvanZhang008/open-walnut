/**
 * His message goes to the thread he is on (2026-11-10: a sent message was not matched to its
 * thread). A Follow up on a thread that was closed opens it again, whoever closed
 * it and however long ago (2026-12-19: a thread is one request of his); a chat message right after
 * his last one is no longer joined to that thread by its timing (the session decides where it goes:
 * src/core/org/thread-explicit-open.ts); the Follow up box on every surface names the thread it goes to.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  emptyThreads, fileMessage, SAME_CONVERSATION_MS, updateThread, type ThreadsFile,
} from '../../../src/core/org/threads-model.js'
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'

const T0 = Date.UTC(2026, 10, 10, 18, 0)
const at = (ms: number) => new Date(T0 + ms).toISOString()
const MIN = 60_000

function one(text: string, ms = 0): { f: ThreadsFile; id: string } {
  const r = fileMessage(emptyThreads('vp'), { text, via: 'chat', at: at(ms) })
  return { f: r.file, id: r.thread.id }
}

describe('a Follow up on a thread that was closed', () => {
  it('opens that thread again with his words, a moment after his acknowledge', () => {
    const { f, id } = one('remove the dictation button on the Mac')
    const acked = updateThread(f, id, { close: 'acked' }, 'human', at(10 * MIN)).file
    const r = fileMessage(acked, { text: 'that was fast, why not before?', via: 'follow-up', threadId: id, at: at(10 * MIN + 22_000) })
    expect(r.created).toBe(false)
    expect(r.joined).toBe('reopened')
    expect(r.thread.id).toBe(id)
    expect(r.thread.closed).toBeUndefined()
    expect(r.thread.state).toBe('working')
    expect(r.file.threads).toHaveLength(1)
  })

  it('a thread closed long ago, or closed by the node, opens again too: no new thread follows it', () => {
    const { f, id } = one('fix the labels')
    const acked = updateThread(f, id, { close: 'acked' }, 'human', at(MIN)).file
    const late = fileMessage(acked, { text: 'wrong again', via: 'follow-up', threadId: id, at: at(MIN + 3 * 24 * 60 * MIN) })
    expect(late.created).toBe(false)
    expect(late.joined).toBe('reopened')
    expect(late.thread.follows).toBeUndefined()
    const nodeClosed: ThreadsFile = { ...f, threads: f.threads.map((t) => ({ ...t, closed: { how: 'acked' as const, at: at(3 * MIN), by: 'task:vp' as const } })) }
    const r = fileMessage(nodeClosed, { text: 'one more thing', via: 'follow-up', threadId: id, at: at(4 * MIN) })
    expect(r.created).toBe(false)
    expect(r.thread.id).toBe(id)
    expect(r.thread.closed).toBeUndefined()
  })
})

describe('a chat message right after his last one', () => {
  it('is never joined to his last thread by its timing', () => {
    const { f, id } = one('Fable 5.2 everywhere')
    const r = fileMessage(f, { text: 'look at the north beds', via: 'chat', joinRecent: SAME_CONVERSATION_MS, at: at(40_000) })
    expect(r.created).toBe(true)
    expect(r.thread.id).not.toBe(id)
  })

  it('the node is told where a reopened follow-up went', () => {
    const base: ThreadHintState = { threadId: 'th-aaaaaa', title: 'Dictation button', created: false, followUp: false, duplicate: false, open: [], closed: [] }
    expect(threadHintText({ ...base, followUp: true, joined: 'reopened' })).toMatch(/follow-up in thread th-aaaaaa "Dictation button", which was closed: filed there.*open again/)
  })
})

describe('every Follow up box names its thread', () => {
  const ROOT = path.resolve(__dirname, '../../..')
  const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
  /** Each surface's Follow up composer and the line that shows the thread's title in it. */
  const SURFACES: Record<string, RegExp> = {
    // Web and the Mac app (one SPA): the box sits on its own card, under the thread's title, and is named for it.
    // A box's own field (threads_box_input) is named for the question of its box, inside that card; one that stands open in a message's row, for that message.
    'web/src/components/org/thread-card-answer.tsx': /const named = inRow \? `\$\{replyName\(box\?\.name \?\? ''\)\}[^\n]* : box \? \(box\.name \? `Follow up on \\u201c\$\{box\.name\}\\u201d` : 'Follow up on this question'\) : `Follow up on \\u201c\$\{title\}\\u201d`;[\s\S]{0,300}aria-label=\{named\}/,
    // The phone: the box on the card, named for the card's own thread, or for the conversation on it
    // that the words go to (threads_keys_below).
    'ios-native/Walnut/Views/Org/OrgThreadsView.swift': /fieldLabel: (?:target\.map\(OrgThreadBoxes\.fieldLabel\) \?\? )?"Follow up on \\u\{201C\}\\\(t\.title\)\\u\{201D\}"/,
  }
  it.each(Object.entries(SURFACES))('%s', (file, re) => { expect(read(file)).toMatch(re) })

  it('the web box is given the card\'s own thread', () => {
    // His words go through the card's one way out of his sight (useLeaveCard.ts), to the card's own thread.
    expect(read('web/src/components/org/OrgThreads.tsx')).toMatch(/<FollowUp threadId=\{t\.id\} title=\{t\.title\} owner=\{owner\} cardOwner=\{t\.owner\} failure=\{leave\.failure\} onSend=\{\(text, images\) => leave\.words\('follow-up', text, \(\) => onFollowUp\(t\.id, text, images\)\)\}/)
  })

  it('no other Follow up composer exists unlisted', () => {
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p) } else if (/\.(tsx|swift)$/.test(e.name) && /Follow up on this request|Write your follow up/.test(read(p))) hits.push(p)
      }
    }
    walk('web/src'); walk('ios-native/Walnut')
    expect(hits.sort()).toEqual(Object.keys(SURFACES).sort())
  })
})
