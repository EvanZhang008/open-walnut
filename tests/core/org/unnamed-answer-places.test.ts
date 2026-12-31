/**
 * A question of his stays in the box where he put it, and waits until a reply answers it: one that names it, one at the end of the
 * turn on it, or one that names none and finds it waiting alone (2026-12-27: his line at the card's foot stood under words that named none, was filed in the Request those
 * words were kept in, and one more reply that named none answered it and the question there, both). Random orders of his lines,
 * his Replies and the agent's words, through the store's own doors, on both backends; after each step the server's list, the page's
 * "No reply yet" and the boxes are what a plain model of the rule says. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-unnamed-places'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { requestGroups } from '../../../src/core/org/request-groups.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { byMessage, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { resetReadMarks } from '../../../src/core/org/reply-turn-read.js'
import { fileThreadMessage, patchThread, readThreads, setThreadAnswers } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { heardOn } from '../../../web/src/components/org/thread-drawn-now'
import { waitsOn } from '../../../web/src/components/org/waits-on'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, ID = 'th-00000000000a', SID = '5e55104a-0000-4000-8000-0000000b0a01', SRC = { sid: SID, host: '__local__' }
const T0 = Date.parse('2026-12-01T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads'), tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`

/** The time the store stamps next: each write is later than the one before it. */
let clock = 0
const tick = (): string => { clock += 60_000; vi.setSystemTime(clock); return new Date(clock).toISOString() }

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
afterAll(async () => { vi.useRealTimers(); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

/** Two Requests, both answered and read. */
async function seed(onDb: boolean): Promise<void> {
  resetReadMarks(); closeThreadsDb(); _resetThreadsBackendForTesting(false)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
  const first = (n: number, min: number, text: string): Raw => { const name = `${String.fromCharCode(64 + n)}1`; return { id: tm(n), at: at(min), text, via: 'chat', req: n, round: name[0], answer: { text: `Answer ${n}.`, at: at(min + 1) }, replies: [{ name, id: rp(n), at: at(min + 1), filedAt: at(min + 1), kind: 'answer', text: `Answer ${n}.`, from: 'answer', placed: true, acted: { at: at(min + 2), how: 'ack' } }] } }
  await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [{ id: ID, title: 'Two beds', titled: true, state: 'answered', by: BY, tno: 1, createdAt: at(0), updatedAt: at(20), messages: [first(1, 1, 'why did the pipe freeze'), first(2, 3, 'which roses are the old ones')] }] }))
  if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  clock = T0 + 60 * 60_000; ended = ''
}
const thread = async (): Promise<Raw> => (await readThreads(N)).threads[0]!
const boxesOf = (t: Raw): string[][] => requestGroups(t as never).map((g) => [...g.ids].sort()).sort((a, b) => a[0]!.localeCompare(b[0]!))
/** The boxes without the messages `less`. */
const without = (boxes: string[][], less: readonly string[]): string[][] => boxes.map((b) => b.filter((id) => !less.includes(id))).filter((b) => b.length).sort((a, b) => a[0]!.localeCompare(b[0]!))
const kept = (t: Raw): Array<{ m: Raw; r: Raw }> => t.messages.flatMap((m: Raw) => (m.replies ?? []).filter((r: Raw) => r.noAnswer).map((r: Raw) => ({ m, r })))

/** What his send names, as the page has it: a box of his by its last reply, the item of words that name none (by name and id, or from a chat card by id alone), a box alone, or no box. */
type On = { re: string; reReplies?: string[]; reReply?: { id: string } } | null
/** `on` as the page's own drawing takes it. */
const heard = (on: NonNullable<On>) => ({ re: on.re, ...(on.reReplies ? { replies: on.reReplies } : {}), ...(on.reReply ? { reply: on.reReply.id } : {}), seen: null })
const file = async (text: string, now: string, on: On): Promise<string> => ((await fileThreadMessage(N, { text, at: now, via: 'follow-up', threadId: ID, sid: SID, ...on } as never)).message as Raw).id
/** Which messages share a number, the ids `named` names said by those names. */
const numbersOf = (t: Raw, named: ReadonlyMap<string, string> = new Map()): string[][] => {
  const by = new Map<string, string[]>()
  for (const m of t.messages) if (m.req !== undefined) by.set(`${m.reqNode ?? ''}#${m.req}`, [...(by.get(`${m.reqNode ?? ''}#${m.req}`) ?? []), named.get(m.id) ?? m.id])
  return [...by.values()].map((ids) => ids.sort()).sort((a, b) => a[0]!.localeCompare(b[0]!))
}
/** He sends `texts` one after another from one field, each before the server has answered the one before it. Their ids. */
async function quick(texts: readonly string[], on: On): Promise<string[]> {
  const before = await thread(), times: string[] = []
  let drawn = before
  for (const text of texts) { times.push(tick()); if (on) drawn = heardOn(drawn as never, undefined, text, times.at(-1), heard(on)) as unknown as Raw }
  const ids: string[] = []
  for (const [i, text] of texts.entries()) ids.push(await file(text, times[i]!, on))
  const after = await thread()
  expect(without(boxesOf(after), ids), `"${texts}" moves no other`).toEqual(boxesOf(before))
  if (on) {
    // As the page draws them from his press on, before the server has them, and as they are after a reload.
    const names = new Map(drawn.messages.slice(-ids.length).map((m: Raw, i: number) => [m.id, ids[i]!] as const)), mates = (boxes: string[][]) => ids.map((id) => boxes.find((b) => b.includes(id))!)
    expect(mates(boxesOf({ ...drawn, messages: drawn.messages.map((m: Raw) => ({ ...m, id: names.get(m.id) ?? m.id })) })), `"${texts}" at his press`).toEqual(mates(boxesOf(after)))
    expect(mates(numbersOf(drawn, names as never)), `"${texts}" by number at his press`).toEqual(mates(numbersOf(after)))
  }
  return ids
}
const his = async (text: string, on: On): Promise<string> => (await quick([text], on))[0]!

const DOORS = ['thread_update', 'line', 'turn end'] as const
type Door = (typeof DOORS)[number]
/** When the agent's last turn ended: the next one is on what he wrote since. */
let ended = ''
/** The agent says `text` by `door`, naming the requests `reqs`; it had read all he wrote. A thread_update names none, and `fresh` says its turn was on a message of his. */
async function says(door: Door, text: string, reqs: number[], fresh = false): Promise<void> {
  const readTo = new Date(clock).toISOString(), after = ended || at(30), now = tick()
  const base = { state: 'answered', reply: text }
  // Said while its turn goes on: that turn ends later, and is on what he wrote before these words too. What was read before it is what the last ended turn read.
  if (door === 'thread_update' && !reqs.length) { await patchThread(N, ID, base as never, BY, SRC, { author: true, ...(ended ? { readTo: ended } : {}) }); return }
  ended = now
  const said = [{ thread: ID, kind: 'answer', readTo, ...(reqs.length ? { reqs } : door === 'line' || !fresh ? { answeredNone: true } : {}) }] as never, saidOut: Raw[] = []
  await patchThread(N, ID, { ...base, reply_is: 'reply' } as never, BY, SRC, { author: true, line: true, said, saidOut: saidOut as never })
  if (door !== 'turn end') return
  const parts = partAnswers(await readThreads(N), [{ thread: ID, part: text, state: 'answered', ...(reqs.length ? { continues: reqs } : {}) } as never], () => true, { after, upTo: now }, now)
  if (parts.length) await setThreadAnswers(N, byMessage(parts, SRC as never), { said, saidOut: saidOut as never, asked: { sid: SID, began: now, since: now, replies: new Map() } })
}

/** The server's list and the page's "No reply yet", with that list and with none served, are `ids`. */
async function waiting(ids: readonly string[], when: string): Promise<void> {
  const t = await thread(), status5 = status5Of(t as never, clock), page = (x: Raw) => t.messages.filter(waitsOn(x as never)).map((m: Raw) => m.id)
  expect([...(status5.unanswered ?? [])].sort(), `${when}: the server`).toEqual([...ids].sort())
  expect(page({ ...t, status5 }).sort(), `${when}: the page`).toEqual([...ids].sort())
  const { status5: _s, ...bare } = t
  expect(page(bare).sort(), `${when}: the page alone`).toEqual([...ids].sort())
}

/** Mulberry32: the same orders on every run. */
const random = (seedNo: number) => { let a = seedNo; return (n: number): number => { a = (a + 0x6d2b79f5) | 0; let x = Math.imul(a ^ (a >>> 15), 1 | a); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) % n } }

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(() => seed(onDb))
  const reqOf = async (id: string): Promise<number> => (await thread()).messages.find((m: Raw) => m.id === id).req
  /** On the words that name none, as his Reply there and the card's own field under it name them. */
  const onKept = ({ m, r }: { m: Raw; r: Raw }): On => ({ re: m.id, reReplies: [r.name], reReply: { id: r.id } })
  /** The same words from their card in the chat, which knows the reply by its id alone. */
  const onKeptById = ({ m, r }: { m: Raw; r: Raw }): On => ({ re: m.id, reReply: { id: r.id } })
  const inBox = (n: number): On => ({ re: tm(n), reReply: { id: rp(n) } })
  /** A box whose reply the page names too (`#5 A3`, thread-card-boxes-model.ts boxRefOf). */
  const inBoxByName = (n: number): On => ({ re: tm(n), reReplies: [`${String.fromCharCode(64 + n)}1`], reReply: { id: rp(n) } })
  const numbers = async (ids: readonly string[]): Promise<number[]> => Promise.all(ids.map(reqOf))
  /** Two questions wait, and words that name neither are kept under the newer one. */
  const twoWait = async (): Promise<{ valve: string; m: Raw; r: Raw }> => {
    await his('Which shelf was wet?', inBox(1))
    const valve = await his('Is the valve warm?', inBox(2))
    await says('line', 'The lower shelf was wet, the upper one stayed dry all along.', [])
    const [k] = kept(await thread())
    expect(k!.m.id).toBe(valve)
    return { valve, ...k! }
  }

  it.each([['one after the other', false], ['the second before the first is filed', true]] as const)('two lines from the Reply of a question that waits, words that name none kept under it, are one there: %s', async (_how, both) => {
    const { valve } = await twoWait(), on: On = { re: valve }, says2 = ['I mean the red valve.', 'The one by the door.']
    const ids = both ? await quick(says2, on) : [await his(says2[0]!, on), await his(says2[1]!, on)]
    const [a, b] = await numbers(ids)
    expect(a).toBe(b)
    expect(boxesOf(await thread()).find((x) => x.includes(valve))).toEqual(expect.arrayContaining([valve, ...ids]))
  })
  it.each([['by name and id', onKept], ['from their chat card, by id alone', onKeptById]] as const)('after a line in that Reply, one on the kept words %s is in no Request of his', async (_how, on) => {
    const { valve, m, r } = await twoWait()
    const line = await his('I mean the red valve.', { re: valve }), tap = await his('Is the tap by the wall shut?', on({ m, r }))
    expect(boxesOf(await thread()).find((b) => b.includes(tap))).toEqual([tap])
    // Two more on that item are one with it, and the Reply of the question still takes its own.
    const [more] = await quick(['The one with the blue tag.'], on({ m, r })), back = await his('It is by the door.', { re: valve }), box = boxesOf(await thread())
    expect(box.find((b) => b.includes(tap))).toEqual([tap, more].sort())
    expect(box.find((b) => b.includes(valve))).toEqual(expect.arrayContaining([valve, line, back]))
  })

  it.each(['thread_update', 'line'] as const)('the walk of 2026-12-27: a line at the foot under words that named none, a Reply in the first box, and one more that names none by %s', async (door) => {
    const shelf = await his('Which shelf was wet?', inBox(1)), valve = await his('Is the valve warm?', inBox(2))
    await says('thread_update', 'The lower shelf was wet, the upper one stayed dry.', [])
    await says('turn end', 'All of them are done: the timer is changed.', [await reqOf(shelf), await reqOf(valve)])
    await waiting([], 'both named')
    const tap = await his('Is the tap by the wall shut?', onKept(kept(await thread())[0]!)), long = await his('How long did the shelf stay wet?', inBox(1))
    const put = boxesOf(await thread())
    expect(put.find((b) => b.includes(tap)), 'a box of its own').toEqual([tap])
    expect(put.find((b) => b.includes(long)), 'in the first box').toContain(tm(1))
    await waiting([tap, long], 'both asked')
    await says(door, 'Two hours. Then all was dry.', [])
    await waiting([tap, long], 'words that name none')
    expect(boxesOf(await thread())).toEqual(put)
    const where = (await thread()).messages.flatMap((m: Raw) => (m.replies ?? []).filter((r: Raw) => r.text.startsWith('Two hours')))
    expect(where.map((r: Raw) => [!!r.noAnswer, r.for])).toEqual([[true, undefined]])
    // One is named; the other waits alone, and takes the next words that name none.
    await says('turn end', 'It stayed wet for two hours in all.', [await reqOf(long)])
    await waiting([tap], 'one named')
    await says(door, 'The tap is shut and dry.', [])
    await waiting([], 'one waited')
    expect(boxesOf(await thread())).toEqual(put)
  })

  it.each(Array.from({ length: 40 }, (_, i) => i + 1))('random order %i', async (no) => {
    const pick = random(no * 7919), waits = new Map<string, string>(), home = new Map([[tm(1), 'box 1'], [tm(2), 'box 2']]), log: string[] = []
    let turns = 0
    for (let k = 0; k < 14; k++) {
      const t = await thread(), boxes = boxesOf(t), aside = kept(t), what = pick(6)
      if (what < 3) {
        // On words that name none, by name or from their chat card; from the Reply of the question they are kept under, or of one that has none; or in no box.
        const words = aside.length ? aside[pick(aside.length)]! : undefined, box = pick(4), onAside = what === 1 && !!words
        // Not in no box right after one that waits from an earlier turn: two such lines in a row are drawn as one until one is answered (request-groups.ts `loose`), an older rule.
        const last = waits.get(t.messages.at(-1)!.id), row = !!last && !last.endsWith(` ${turns}`)
        const on = what === 0 && !row ? null : onAside ? (pick(2) ? onKept : onKeptById)(words) : box === 3 && words ? { re: words.m.id } : (pick(2) ? inBox : inBoxByName)((box % 2) + 1)
        log.push(`${k} his ${JSON.stringify(on)}`)
        // One line, or two in a row before the server has the first.
        const ids = await quick(pick(3) ? [`Question ${k} of bed ${no}?`] : [`Question ${k} of bed ${no}?`, `And the other half of ${k}?`], on), its = boxesOf(await thread()).find((b) => b.includes(ids[0]!))!
        log.push(`  ${ids.join(', ')}`)
        expect(its, log.join('\n')).toEqual(expect.arrayContaining(ids))
        if (on) expect(new Set(await numbers(ids)).size, `one number for what he typed in one Reply\n${log.join('\n')}`).toBe(1)
        if (on && !onAside) expect(its, log.join('\n')).toContain(on.re)
        if (on && onAside) expect(its, log.join('\n')).not.toContain(on.re)
        // Asked together: in one box, with no words of the agent's between.
        for (const id of ids) {
          home.set(id, home.get(its.find((x) => home.has(x)) ?? '') ?? `box of ${k}`)
          waits.set(id, `${home.get(id)}, turn ${turns}`)
        }
      } else {
        const open = [...waits.keys()], several = what === 5 && open.length > 1, chosen = what === 3 || !open.length ? [] : several ? open.filter(() => pick(2)).slice(0, 3) : [open[pick(open.length)]!]
        // Those asked together before one it names too: named alone, its answer stands for them only once the thread is handed back (unnamed-answer.test.ts).
        const names = open.filter((id, i) => open.some((x, j) => j >= i && chosen.includes(x) && waits.get(x) === waits.get(id)))
        const door = DOORS[pick(3)]!, text = `Words ${k} for bed ${no}: ${'the soil is dry and warm '.repeat(1 + pick(2))}.`
        const reqs = await Promise.all(names.map(reqOf)), units = new Set(waits.values())
        // A turn on a question of his names it: words at its end that name none are the newest one's it read, whatever else waits.
        const newest = door === 'turn end' && !names.length ? open.filter((id) => waits.get(id)!.endsWith(` ${turns}`)).pop() : undefined, its = newest && waits.get(newest)
        await says(names.length && door === 'thread_update' ? 'line' : door, text, [...new Set(reqs)], !!newest)
        log.push(`${k} agent ${door} names ${names.join(',') || 'none'}`)
        // Named, the messages of those numbers and no other; naming none, all that were asked together where nothing else waits.
        for (const id of open) if (names.length ? reqs.includes(await reqOf(id)) : its ? waits.get(id) === its : units.size === 1) waits.delete(id)
        if (door !== 'thread_update' || names.length) turns++
        expect(boxesOf(await thread()), `no box changes by the agent's words\n${log.join('\n')}`).toEqual(boxes)
      }
      await waiting([...waits.keys()], log.join('\n'))
    }
  })
})
