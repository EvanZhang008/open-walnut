/**
 * request="#57" on a card line: its words stand in #57's Request and answer #57 alone (request-place.ts requestLines). What he wrote new in that turn
 * goes on waiting until words name it: read as answered by them it was never looked at again, and the answer to #57 stood under another message. Where
 * the same words answer both, a line names both, at once or later with no words (answers-too.ts). Made-up garden talks; the whole turn's end is run.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-request-names-only'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { requestsOn } from '../../../src/core/org/request-place.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Reply = { id: string; name: string; text: string; for?: number[]; noAnswer?: true }
type M = { id: string; req?: number; reqNode?: string; at: string; replies?: Reply[] }
let n = 0, node = '', id = '', clock = 0, lastEnd = '', seed = 1, live = false
const START = Date.now() - 20 * 86400_000
/** The time of his next message or turn's end: days ago, so every answer, written at the real time, is newer; with `live`, the real time, later than all written so far. */
const tick = (): string => {
  if (!live) return new Date(START + ++clock * 60_000).toISOString()
  const spin = (): number => { const t = Date.now(); while (Date.now() === t); return Date.now() }
  const at = spin(); spin()
  return new Date(at).toISOString()
}
const rnd = (k: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed >>> 9) % k }
const NEW = (title: string): string => `request="new" title="${title}" about="Why it is wanted"`

/** An empty home with one card to come, kept in the database or in files. */
async function begin(db: boolean): Promise<void> {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetThreadsBackendForTesting(db); _forgetNumberMarks(); resetHeldCards()
  await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); setRequestResponse(true)
  another()
}
function another(): void { node = `writer-${++n}`; id = ''; clock = 0; lastEnd = tick() }
beforeEach(() => { live = false; return begin(true) })
afterAll(async () => {
  setRequestResponse(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const kept = async (): Promise<OrgThread> => (await store.readThreads(node)).threads.find((t) => t.id === id)!
const his = async (): Promise<M[]> => (await kept()).messages as never
async function he(text: string, more: object = {}): Promise<void> {
  const m = await store.fileThreadMessage(node, { text, via: 'chat', at: tick(), ...(id ? { threadId: id } : {}), ...more } as never)
  id ||= m.thread.id
}
/** The agent's turn ends with these blocks, each [words, attributes]; answers what it is told. */
async function turn(...blocks: Array<[string, string]>): Promise<string[]> {
  const reply = blocks.map(([words, attrs]) => `<walnut-card open="${id}"/>\n${words}\n<walnut-card thread="${id}" ${attrs} latest="Pond: looked at"/>`).join('\n\n'), endedAt = tick()
  const res = await applyReplyCards({ task: { id: node, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply, replies: [reply], endedAt, turn: { after: lastEnd, upTo: endedAt } as never })
  lastEnd = endedAt
  return [...res.refused, ...res.notes].map((r) => (r as { reason: string }).reason)
}
/** His messages that wait once the card is handed back, by their place; at work, one an answer stands for reads as waiting. */
const waiting = (t: OrgThread): number[] => { const open = status5Of({ ...t, state: 'pending' } as never, Date.now()).unanswered ?? []; return t.messages.flatMap((m, i) => (open.includes(m.id) ? [i + 1] : [])) }
const waits = async (): Promise<number[]> => waiting(await kept())
const said = async (): Promise<string[][]> => (await his()).map((m) => (m.replies ?? []).map((r) => `${r.text}${r.for ? ` for ${r.for.join(' ')}` : ''}`))
const inRequests = async (): Promise<Array<[string | undefined, number[]]>> => { const t = await kept(); return requestsOn(t).map((r) => [r.title, t.messages.flatMap((m, i) => (r.ids.includes(m.id) ? [i + 1] : []))]) }

/** The pump, answered; the hedge, answered or left waiting; then the roof, new in the turn to come. */
async function roofAsked(hedge: 'answered' | 'left', titled = true): Promise<M[]> {
  another()
  await he('Why does the pump stop?'); await turn(['Old timer.', `state="done" ${titled ? NEW('Mend the pump') : ''}`])
  await he('What of the hedge?'); await turn(hedge === 'left' ? ['', `state="wip" ${titled ? NEW('Cut the hedge') : ''}`] : ['It is cut.', `state="done" ${titled ? NEW('Cut the hedge') : ''}`])
  await he('Is the roof dry?')
  return his()
}

describe('a line that names an older message of his', () => {
  it.each([['answered', true], ['left', true], ['answered', false], ['left', false]] as const)('answers that one alone, and the new one waits: the older %s, titles %s', async (hedge, titled) => {
    for (const how of ['number', 'id']) {
      const [, m, roof] = await roofAsked(hedge, titled)
      const told = await turn(['Cut it lower.', `state="done" request="${how === 'id' ? m!.id : `#${m!.req}`}"`])
      expect((await said()).slice(1)).toEqual([[...(hedge === 'left' ? [] : ['It is cut.']), 'Cut it lower.'], []])
      expect(await waits()).toEqual([3])
      // One line, told once, with the form that names both: nothing to write again.
      expect(told).toEqual([`${id}: these words went to #${m!.req}; #${roof!.req} (${roof!.id}) waits for an answer. If they answer it too, end with a line there of no words: request="#${m!.req} #${roof!.req}".`])
      expect(told[0]!.length).toBeLessThan(250)
      if (titled) expect((await inRequests())[1]).toEqual(['Cut the hedge', [2, 3]])
    }
  })

  it('the new one goes along to a Request where nothing waited, and else stays in the one going on when he wrote it', async () => {
    const [pump] = await roofAsked('answered')
    await turn(['A new timer came.', `state="done" request="#${pump!.req}"`])
    expect([await inRequests(), await waits()]).toEqual([[['Mend the pump', [1, 3]], ['Cut the hedge', [2]]], [3]])
    another()
    await he('Why does the pump stop?'); await turn(['', `state="wip" ${NEW('Mend the pump')}`]); await he('What of the hedge?'); await turn(['It is cut.', `state="done" ${NEW('Cut the hedge')}`]); await he('Is the roof dry?')
    await turn(['Old timer.', `state="done" request="#${(await his())[0]!.req}"`])
    expect([await inRequests(), await waits()]).toEqual([[['Mend the pump', [1]], ['Cut the hedge', [2, 3]]], [3]])
  })

  it('two blocks, one for each, are two answers, and nothing is told', async () => {
    const [, m] = await roofAsked('answered')
    expect(await turn(['Cut it lower.', `state="done" request="#${m!.req}"`], ['It is dry.', 'state="done"'])).toEqual([])
    expect([(await said()).slice(1), await waits()]).toEqual([[['It is cut.', 'Cut it lower.'], ['It is dry.']], []])
  })
})

describe('two older ones the agent passed over in one turn', () => {
  /** The gate, in a Request; then the roof, typed in the chat, and the hedge, typed on the gate: two numbers, both read and left waiting by one turn. */
  async function passedOver(): Promise<M[]> {
    another()
    await he('Is the gate shut?'); await turn(['It is.', `state="done" ${NEW('Walk round the garden')}`])
    await he('Is the roof dry?'); await he('What of the hedge?', { via: 'follow-up', re: (await his())[0]!.id }); await turn(['', 'state="wip"'])
    expect((await his()).map((m) => m.req)).toEqual([1, 2, 3])
    return his()
  }
  // Two messages passed over by one write have one time: written in two moments they would be two questions by luck.
  const together = async (): Promise<void> => { const at = (await his()).map((m) => (m as { passedAt?: string }).passedAt); if (at[1] !== at[2]) await store.rewriteThreads(node, (file) => ({ file: { ...file, threads: file.threads.map((t) => ({ ...t, messages: t.messages.map((m, i) => (i ? { ...m, passedAt: at[1] } : m)) })) }, ids: new Set([id]) }) as never) }

  it.each([[1, 2], [2, 1]])('an answer that names one of them leaves the other waiting: number %i', async (named, other) => {
    const m = await passedOver(); await together()
    const told = await turn(['It is seen to.', `state="done" request="#${m[named]!.req}"`])
    expect((await said())[named]).toEqual(['It is seen to.'])
    expect(await waits()).toEqual([other + 1])
    expect(told).toEqual([`${id}: these words went to #${m[named]!.req}; #${m[other]!.req} (${m[other]!.id}) waits for an answer. If they answer it too, end with a line there of no words: request="#${m[named]!.req} #${m[other]!.req}".`])
    // And the line it is told of answers it.
    expect(await turn(['', `state="done" request="#${m[named]!.req} #${m[other]!.req}"`])).toEqual([])
    expect([(await said()).flat().length, await waits()]).toEqual([2, []])
  })

  it('words that name none, or both, answer both', async () => {
    for (const both of [false, true]) {
      const m = await passedOver(); await together()
      expect(await turn(['All is well.', `state="done"${both ? ` request="#${m[1]!.req} #${m[2]!.req}"` : ''}`])).toEqual([])
      expect(await waits(), String(both)).toEqual([])
    }
  })

  it('a line of no words that names a third with one of them leaves the other waiting', async () => {
    const m = await passedOver(); await together()
    await turn(['It is oiled too.', `state="done" request="#${m[0]!.req}"`])
    expect(await waits()).toEqual([2, 3])
    await turn(['', `state="done" request="#${m[0]!.req} #${m[2]!.req}"`])
    expect(await waits()).toEqual([2])
  })
})

describe('words that answer both', () => {
  it('are one answer on a line that names both', async () => {
    const [, m, roof] = await roofAsked('answered')
    expect(await turn(['Both are done.', `state="done" request="#${m!.req}, #${roof!.req}"`])).toEqual([])
    expect([(await said()).flat().filter((x) => x.startsWith('Both')), await waits()]).toEqual([[`Both are done. for ${m!.req}`], []])
  })

  it('are in the older one\'s Request with the new one, where he came back to it', async () => {
    for (const [title, order] of [['', 'older first'], [' title="Mend the pump for good" about="It stops at night"', 'older first'], [' title="Mend the pump for good"', 'new first'], [' title="Mend the pump for good"', 'by ids']]) {
      const [pump, , roof] = await roofAsked('answered'), names = order === 'by ids' ? [roof!.id, pump!.id] : order === 'new first' ? [`#${roof!.req}`, `#${pump!.req}`] : [`#${pump!.req}`, `#${roof!.req}`]
      expect(await turn(['A new timer came.', `state="done" request="${names.join(' ')}"${title}`]), order).toEqual([])
      expect([await inRequests(), await said(), await waits()]).toEqual([[[title ? 'Mend the pump for good' : 'Mend the pump', [1, 3]], ['Cut the hedge', [2]]], [['Old timer.'], ['It is cut.'], [`A new timer came. for ${pump!.req}`]], []])
    }
  })

  it.each(['alone', 'below other words', 'above other words', 'by ids'])('are said to by a later line of no words, %s: the answer stays where it is, once, and answers both', async (where) => {
    const [, m, roof] = await roofAsked('answered')
    await turn(['Both are done.', `state="done" request="#${m!.req}"`])
    const both: [string, string] = ['', `state="done" request="${where === 'by ids' ? `${m!.id} ${roof!.id}` : `#${m!.req} #${roof!.req}`}"`], other: [string, string] = ['The gate is shut.', 'state="done"']
    const before = (await his())[1]!.replies!.at(-1)!
    if (where.endsWith('other words')) await he('And the gate?')
    expect(await turn(...(where === 'below other words' ? [other, both] : where === 'above other words' ? [both, other] : [both]))).toEqual([])
    expect((await said()).slice(1)).toEqual([['It is cut.', `Both are done. for ${roof!.req}`], [], ...(where.endsWith('other words') ? [['The gate is shut.']] : [])])
    expect(await waits()).toEqual([])
    expect((await his())[1]!.replies!.at(-1)).toEqual({ ...before, for: [roof!.req] })
  })

  it('a line of no words takes the words the turn said before it, where none of those named has an answer', async () => {
    another()
    await he('Why does the pump stop?'); await turn(['', 'state="wip"']); await he('Is the roof dry?')
    const [a, b] = await his(), reply = [`<walnut-card open="${id}"/>\nBoth are done.\n<walnut-card thread="${id}" state="wip" latest="Pond: looked at"/>`, `<walnut-card thread="${id}" state="done" request="#${a!.req} #${b!.req}" latest="Pond: looked at"/>`], endedAt = tick()
    await applyReplyCards({ task: { id: node, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply: reply[1], replies: reply, endedAt, turn: { after: lastEnd, upTo: endedAt } as never })
    expect([(await said()).flat().length, await waits()]).toEqual([1, []])
  })

  describe('an answer said before he asked is none to it', () => {
    /** The turn ends with a line of no words that names `names`; `earlier`: what it said before that. */
    const ends = async (names: M[], earlier?: string): Promise<string[]> => {
      const line = `<walnut-card thread="${id}" state="done" request="${names.map((m) => `#${m.req}`).join(' ')}" latest="Pond: looked at"/>`, endedAt = tick()
      const res = await applyReplyCards({ task: { id: node, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply: line, replies: [...(earlier ? [earlier] : []), line], endedAt, turn: { after: lastEnd, upTo: endedAt } as never })
      lastEnd = endedAt
      return [...res.refused, ...res.notes].map((r) => (r as { reason: string }).reason)
    }
    beforeEach(() => { live = true })

    it('the words the turn said before the line are filed, and answer both', async () => {
      const [, m, roof] = await roofAsked('answered')
      await ends([m!, roof!], 'Both are dry and cut now.')
      expect([await said(), await waits()]).toEqual([[['Old timer.'], ['It is cut.'], [`Both are dry and cut now. for ${m!.req}`]], []])
    })

    it('with no words in the turn, the new one goes on waiting', async () => {
      const [, m, roof] = await roofAsked('answered')
      expect(await ends([m!, roof!])).toEqual([`${id}: these words were there already and are not filed again; #${roof!.req} (${roof!.id}) waits for an answer. If they answer it, say them over a line with request="<its id>", one for each.`])
      expect([await said(), await waits()]).toEqual([[['Old timer.'], ['It is cut.'], []], [3]])
    })

    it('one asked before the answer is answered by it, one asked after goes on waiting', async () => {
      const [, m, roof] = await roofAsked('answered')
      await turn(['Both are done.', `state="done" request="#${m!.req}"`])
      await he('And the gate?')
      const gate = (await his())[3]!
      await ends([m!, gate])
      expect((await said())[1]).toEqual(['It is cut.', 'Both are done.'])
      expect(await waits()).toEqual([3, 4])
      await ends([m!, roof!, gate])
      expect((await said())[1]).toEqual(['It is cut.', `Both are done. for ${roof!.req}`])
      expect(await waits()).toEqual([4])
    })
  })
})

describe.each([['the database', true], ['files', false]] as const)('on long used cards, kept in %s', (_name, db) => {
  it('no answer that names a message is filed elsewhere, that message waits no more, and a new one nobody named goes on waiting', async () => {
    await begin(db)
    const elsewhere: string[] = [], stillWaits: string[] = [], taken: string[] = []
    let named = 0, beside = 0, open = 0
    for (let run = 1; run <= Number(process.env.RUNS ?? 12); run++) {
      seed = run * 104729; another()
      await he('Why does the pump stop?'); if (rnd(2)) await turn(['Old timer.', `state="done" ${NEW('Mend the pump')}`])
      for (let step = 0; step < 24; step++) {
        const t = await kept(), all = t.messages as unknown as M[], k = rnd(12), m = all[rnd(all.length)]!, words = `Said ${step}.`, where = `run ${run} step ${step}`
        if (k < 4) await he(`Line ${step}?`)
        else if (k < 5) { const r = (m.replies ?? []).at(-1); if (r) await he(`On that ${step}?`, { via: 'follow-up', re: m.id, reReply: r.id, reReplies: [r.name] }) }
        else if (k < 7) await turn([words, 'state="done"'])
        else if (k < 9) {
          if (m.req === undefined) continue
          const was = new Set(waiting(t)), fresh = all.flatMap((x, i) => (x.at > lastEnd && x.req !== m.req && was.has(i + 1) ? [i + 1] : []))
          named++; await turn([words, `state="done" request="${rnd(2) ? m.id : `#${m.req}`}"`])
          const now = await kept(), is = waiting(now), got = (now.messages as unknown as M[]).filter((x) => x.replies?.some((r) => r.text === words && !r.noAnswer))
          if (!got.length || got.some((x) => x.req !== m.req)) elsewhere.push(where)
          if (is.includes(all.indexOf(m) + 1)) stillWaits.push(where)
          beside += fresh.length; open += fresh.filter((i) => is.includes(i)).length
          if (fresh.some((i) => !is.includes(i))) taken.push(where)
        } else if (k < 10) await turn([words, `state="done" ${NEW(`Matter ${step}`)}`])
        else { await store.patchThread(node, id, { state: 'answered', reply: words } as never, `task:${node}` as never); lastEnd = tick() }
      }
    }
    if (process.env.RUNS) console.log('COUNT', JSON.stringify({ named, elsewhere: elsewhere.length, stillWaits: stillWaits.length, beside, open }))
    expect(named).toBeGreaterThan(20)
    expect({ elsewhere, stillWaits, taken }).toEqual({ elsewhere: [], stillWaits: [], taken: [] })
  }, 120_000)
})
