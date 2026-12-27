/**
 * One answer to a Request that holds several lines of his is stored once, under the newest of them the turn had read, and
 * answers them all (2026-12-27: a card line with continues="#1" filed it under the newest line, the same turn's end filed the
 * same words again under the older one, and he had one answer twice to read). On the writer's own card and another task's,
 * on both stores. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-answer-two-lines'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { resetTurnEndsHeard } from '../../../src/core/org/turn-end-late.js'
import { _forgetThreadHoldersForTesting } from '../../../src/core/org/thread-holder-find.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import * as store from '../../../src/core/org/threads-store.js'

const START = Date.now()
const ago = (min: number) => new Date(START - min * 60_000).toISOString()
const T = 'th-00000000be01', ANSWER = 'The near bed is two feet deep, and stony.'
let n = 0

afterAll(async () => { _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

type Line = { req: number; min: number; text: string; said?: string }
type Reply = { id: string; text: string; for?: number[] }

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_store, db) => {
  describe.each([['the writer\'s own card', true], ['a card another task holds', false]] as const)('%s', (_whose, own) => {
    let writer = '', holder = ''
    beforeEach(async () => {
      closeThreadsDb()
      await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
      _resetThreadsBackendForTesting(db); _forgetNumberMarks(); _forgetThreadHoldersForTesting(); resetHeldCards()
      await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
      writer = `writer-${++n}`; holder = own ? writer : `holder-${n}`
    })

    /** His card, holding these lines of his. */
    const card = async (...lines: Line[]) => {
      const messages = lines.map((l, i) => ({
        id: `tm-0000000be0${i + 1}`, at: ago(l.min), text: l.text, via: 'chat', readsNothing: true, req: l.req, round: 'A',
        ...(l.said ? { answer: { text: l.said, at: ago(l.min - 1) }, replies: [{ id: `rp-0000000be0${i + 1}`, name: 'A1', at: ago(l.min - 1), filedAt: ago(l.min - 1), kind: 'answer', text: l.said, from: 'answer', placed: true, acted: { how: 'ack', at: ago(l.min - 2) } }] } : {}),
      }))
      const thread = { id: T, title: 'Two beds', titled: true, state: 'working', createdAt: ago(90), updatedAt: ago(5), messages }
      await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${holder}.json`), JSON.stringify({ version: 1, taskId: holder, threads: [thread] }))
    }
    /** One turn of the writer, ended `end` minutes ago or at that time, answers on the card. */
    const says = async (words: string, attrs: string, end: number | string) => {
      const reply = `<walnut-card open="${T}"/>\n${words}\n<walnut-card thread="${T}" state="answered" ${attrs}/>`, at = typeof end === 'string' ? end : ago(end)
      await applyReplyCards({ task: { id: writer, title: 'Beds', threads_on: true } as never, sessionId: `sid-${writer}`, reply, replies: [reply], endedAt: at, turn: { after: new Date(Date.parse(at) - 120_000).toISOString(), upTo: at } as never } as never)
    }
    const now = async () => (await store.readThreads(holder)).threads.find((t) => t.id === T)!
    /** Under each line of his, the answers kept there. */
    const kept = async () => (await now()).messages.map((m) => ((m as unknown as { replies?: Reply[] }).replies ?? []).map((r) => r.text))
    /** The lines that wait for an answer, and how many answers he is asked to read. */
    const left = async () => {
      const s = status5Of(await now() as never, Date.now()), all = (await now()).messages
      return { wait: (s.unanswered ?? []).map((id) => all.findIndex((m) => m.id === id) + 1), read: Object.values(s.messages).filter((x) => x === 'read').length }
    }

    it.each([
      ['two lines', [{ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 1, min: 20, text: 'And is it stony?' }], [[], [ANSWER]]],
      ['three lines', [{ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 1, min: 25, text: 'And is it stony?' }, { req: 1, min: 20, text: 'Can I plant there?' }], [[], [], [ANSWER]]],
      ['two lines after one that has its answer', [{ req: 1, min: 40, text: 'Is there a near bed?', said: 'Yes, by the wall.' }, { req: 1, min: 30, text: 'How deep is it?' }, { req: 1, min: 20, text: 'And is it stony?' }], [['Yes, by the wall.'], [], [ANSWER]]],
      ['two lines, the last one no question', [{ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 1, min: 20, text: 'ok, thanks' }], [[], [ANSWER]]],
      ['two lines with another Request between', [{ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 2, min: 25, text: 'Is the gate shut?', said: 'It is shut.' }, { req: 1, min: 20, text: 'And is it stony?' }], [[], ['It is shut.'], [ANSWER]]],
      ['two lines, and a newer Request that still waits', [{ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 1, min: 25, text: 'And is it stony?' }, { req: 2, min: 20, text: 'Is the gate shut?' }], [[], [ANSWER], []], [3]],
    ] as Array<[string, Line[], string[][], number[]?]>)('%s: the answer stands once, under the newest, and answers them all', async (_what, lines, want, wait = []) => {
      await card(...lines)
      await says(ANSWER, 'continues="#1"', 1)
      expect(await kept()).toEqual(want)
      expect(await left()).toEqual({ wait, read: 1 })
    })

    it('the same end read again files nothing more', async () => {
      await card({ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 1, min: 20, text: 'And is it stony?' })
      await says(ANSWER, 'continues="#1"', 1)
      resetHeldCards()
      await says(ANSWER, 'continues="#1"', 1)
      expect(await kept()).toEqual([[], [ANSWER]])
      expect(await left()).toEqual({ wait: [], read: 1 })
    })

    it('a line he wrote after the turn ended holds nothing of it and waits', async () => {
      await card({ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 1, min: 20, text: 'And is it stony?' }, { req: 1, min: 3, text: 'Can I plant there?' })
      await says(ANSWER, 'continues="#1"', 10)
      expect(await kept()).toEqual([[], [ANSWER], []])
      expect(await left()).toEqual({ wait: [3], read: 1 })
    })

    it('the same short words of two turns stay two answers, each under its line', async () => {
      await card({ req: 1, min: 30, text: 'Water the near bed.' })
      // In real time, one after the other: each turn ends after what stands on the card by then.
      const tick = async () => { await new Promise((r) => setTimeout(r, 5)); return new Date().toISOString() }
      await says('Done.', 'continues="#1"', await tick())
      const more = { id: 'tm-0000000be02', at: await tick(), text: 'Now the far bed.', via: 'chat', readsNothing: true, req: 1, round: 'A' }
      await store.writeThreadsFor(holder, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === T ? { ...t, messages: [...t.messages, more as never] } : t)) }, out: undefined, changed: { kind: 'updated' as const, threadId: T } }))
      const end = await tick()
      for (const again of [false, true]) {
        if (again) { resetHeldCards(); resetTurnEndsHeard() }
        await says('Done.', 'continues="#1"', end)
        expect(await kept(), again ? 'the same end read again' : 'read once').toEqual([['Done.'], ['Done.']])
      }
      expect((await left()).wait).toEqual([])
    })
  })
})
