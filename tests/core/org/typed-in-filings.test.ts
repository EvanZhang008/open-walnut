/**
 * Every writer that files his follow-up on a card of a task below stores the list he typed it in
 * (`delivery.via`, thread-reply.ts), so an answer to it he has not read keeps the card listed there
 * (thread-view.ts unreadReplyLists). Review F4, 2026-12-12: his words on a subtask's card in a lead's
 * list, sent through the companion while the leader was away, were filed later by
 * delivered-send-filing.ts through the capture's filing only, with no delivery at all, so the card
 * left the lead's list with its answer unread.
 *
 * The guard at the end enumerates every call of the store's fileThreadMessage from the source: each
 * files on the node he typed in (named here with why), or stores `delivery` with the viewer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-typed-in-filings'))

const below = vi.hoisted(() => ({ node: '', thread: null as unknown }))
vi.mock('../../../src/core/org/thread-popup.js', async (orig) => {
  const m = await orig<typeof import('../../../src/core/org/thread-popup.js')>()
  // The thread his words name is a card of the task below this node (findThreadOwner's answer).
  return { ...m, elsewhereThread: async () => ({ node: below.node, thread: below.thread }), poppedOne: async () => ({ owner: { task_id: below.node, title: 'Seed trays' } }) }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import * as store from '../../../src/core/org/threads-store.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { deliverMovedFollowUp } from '../../../src/core/org/thread-follow.js'

const LEAD = 'lead-beds', SUB = 'sub-trays', ID = 'th-0000ty000001'
const at = (min: number) => new Date(Date.UTC(2026, 11, 12, 9, min)).toISOString()
const card = { id: ID, title: 'Basil trays', titled: true, state: 'needs', createdAt: at(0), updatedAt: at(1), ask: 'Which trays?', needsAt: at(1), messages: [{ id: 'tm-ty-000001', at: at(0), text: 'Sow the basil this week', via: 'chat', readsNothing: true }] }

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${SUB}.json`), JSON.stringify({ version: 1, taskId: SUB, threads: [card] }))
  below.node = SUB
  below.thread = (await store.readThreads(SUB)).threads[0]
})
afterEach(() => { below.thread = null })

const his = async (text: string) => (await store.readThreads(SUB)).threads.find((t) => t.id === ID)!.messages.find((m) => m.text === text)

describe('his words on a card of a task below, filed after they reached a session', () => {
  it('the companion\'s delivered send (the capture\'s filing only) stores the list he typed it in', async () => {
    const cap = await prepareThreadCapture({ task: { id: LEAD, threads_on: true }, message: 'South trays, please', inChat: true, threadId: ID, key: 'msg-ty-0001', fileOnly: true, now: Date.parse(at(5)) } as never)
    expect(cap?.hint.popped).toBe(true)
    await cap!.commit({ told: false } as never)
    const m = await his('South trays, please')
    expect(m?.delivery).toMatchObject({ state: 'delivered', via: LEAD, told: true })
  })

  it('a moved follow-up filed only stores the list of the node it was typed in', async () => {
    await deliverMovedFollowUp({ node: SUB, threadId: ID, title: 'Basil trays', message: 'North trays after all', key: 'msg-ty-0002', from: LEAD, filed: false, fileOnly: true, at: at(6) })
    const m = await his('North trays after all')
    expect(m?.delivery).toMatchObject({ state: 'delivered', via: LEAD, told: true })
  })
})

describe('guard: every filing of his words on a card of a task below says where he typed them', () => {
  const SRC = path.resolve(__dirname, '../../../src')
  /**
   * The calls that file on the node he typed in (its own list: no `via` to store), each with why.
   * Every other call files on a card of a task below and must store `delivery` (with the viewer).
   */
  const OWN_LIST: Record<string, string> = {
    'web/routes/org-threads-v1.ts': 'POST .../threads with no thread below (elsewhereThread answered none): files on task.id, the list he typed in; one below goes through replyOnThread',
    'core/org/thread-capture.ts#store.fileThreadMessage(taskId': 'a reply on an ask thread of the node itself (taskId is the capture\'s own node)',
    'core/org/thread-capture.ts#store.fileThreadMessage(task.id': 'the capture\'s own filing on the node whose chat took his words',
    'core/org/threads-store.ts': 'follows a moved thread with the caller\'s input whole (`...rest` keeps its delivery)',
  }
  const BELOW: readonly string[] = [
    'core/org/thread-reply.ts', // replyOnThread: delivery with via = viewer
    'core/org/thread-capture.ts#store.fileThreadMessage(below.node', // the delivered send's filing (review F4)
    'core/org/thread-follow.ts', // a moved follow-up filed only (review F4)
  ]

  function calls(): Array<{ key: string; call: string }> {
    const out: Array<{ key: string; call: string }> = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name)) {
          const text = fs.readFileSync(p, 'utf8')
          const rel = path.relative(SRC, p)
          for (const match of text.matchAll(/(?:store\.)?fileThreadMessage\((\w+(?:\.\w+)?)/g)) {
            const at = match.index!
            if (/function\s+$/.test(text.slice(Math.max(0, at - 16), at))) continue
            const call = text.slice(at, text.indexOf('\n', text.indexOf(')', at)) + 1 || undefined)
            const named = `${rel}#${match[0]}`
            out.push({ key: [...Object.keys(OWN_LIST), ...BELOW].find((k) => k === named) ?? rel, call })
          }
        }
      }
    }
    walk(SRC)
    return out
  }

  it('each call is named: on his own list, or below with its delivery', () => {
    const found = calls()
    expect(found.length).toBeGreaterThanOrEqual(BELOW.length + Object.keys(OWN_LIST).length)
    for (const { key, call } of found) {
      const own = key in OWN_LIST, low = BELOW.includes(key)
      expect(own || low, `a new filing of his words: ${key}\n${call}\nname it in OWN_LIST (with why) or store delivery.via and add it to BELOW`).toBe(true)
      if (low) expect(call, `${key} files on a card below with no delivery`).toMatch(/delivery|typedIn|typedHere/)
    }
    // Each named one still exists.
    for (const k of [...Object.keys(OWN_LIST), ...BELOW]) expect(found.some((f) => f.key === k), `${k} is gone: take it out`).toBe(true)
  })
})

