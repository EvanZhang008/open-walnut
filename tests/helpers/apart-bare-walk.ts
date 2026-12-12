/**
 * QA r27's under-apart shape (2026-12-12, both switches on: threads_followup_joins and
 * threads_apart_own_card), walked on a real server through the real card-line path
 * (tests/helpers/reply-card-flow.ts) for one chat: a project's lead, or a task below it. Round 4: his
 * question opens a card, the reply puts it under the matter card (and gives that card words of its
 * own, so it stays a sub-card). Round 5: his next message, another piece of work and no question,
 * is filed on that sub-card by timing; the reply's line for it says only state, under= the matter
 * card and apart="<why>", no title. Before: no split (the signal wanted a title), so the tangent
 * stayed a box on the sub-card and Walnut's later reads moved it elsewhere (a status split on the
 * lead, the join check onto the matter card on the child), its card line pointing at the sub-card.
 * Now it leaves for a card of its own at the turn's end, its answer on it, the reply's line on it.
 * Rounds 6 and 7: another matter, title= and apart= with no under=: his tangent is its own top card.
 *
 * The file using it mocks constants.js and the daemon file reader first (one flow per file).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { readThreads } from '../../src/core/org/threads-store.js'
import { followUpJoinsNow, threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { cliTakesAndAnswers, filedUnder, flow, setTag, say, startFlow, stopFlow, stopHook, turnEnds } from './reply-card-flow.js'

type Who = 'lead' | 'child'

async function makeChat(who: Who, base: string, project: string): Promise<string> {
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect(res.status, await res.clone().text()).toBeLessThan(300)
    return (await res.json()) as { task: { id: string } }
  }
  // A project with open work has a lead to contact (org-v1.ts /org/contact makes it).
  await post('/api/tasks', { title: 'Allotment water bills', project, source: 'local' })
  const lead = (await post('/api/v1/org/contact', { to: project })).task.id
  if (who === 'lead') return lead
  return (await post('/api/tasks', { title: 'Allotment cost check (subtask)', project, parent_task_id: lead, source: 'local' })).task.id
}

export function apartBareWalk(who: Who, sid: string): void {
  const threads = async () => (await readThreads(flow.taskId)).threads
  const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
  const holding = async (text: string) => (await threads()).find((t) => !t.mergedInto && !t.closed && t.messages.some((m) => m.text === text))
  const settled = (id: string) => vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })
  /** The threads the reply row of the last turn draws a line for, read through the history route the page reads (a reload). */
  const drawn = async (): Promise<string[]> => {
    const res = await fetch(`${flow.base}/api/sessions/${flow.sid}/history`)
    expect(res.status).toBe(200)
    const rows = ((await res.json()) as { messages: Array<{ role: string; thread?: { id: string }; wrote?: Array<{ id: string }> }> }).messages
    const row = rows.filter((r) => r.role === 'assistant').at(-1)
    return [...new Set([...(row?.thread ? [row.thread.id] : []), ...(row?.wrote ?? []).map((t) => t.id)])].sort()
  }
  let bed = ''

  beforeAll(async () => {
    _resetOrgEnabledForTesting(true)
    setAuditReadOverride('join', async (input) => [...input.matchAll(/^(\d+)\. A:/gm)].map(([, i]) => `${i} UNSURE: not read`).join('\n'))
    await startFlow({ sid, title: 'Allotment helper', project: 'Allotment', task: (base) => makeChat(who, base, 'Allotment') })
    process.env.WALNUT_THREAD_JOIN_SECS = '180'
    await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_one_matter: true, threads_layers: true, threads_followup_joins: true, threads_apart_own_card: true, threads_reply_is_card: true, reply_turn_threads: true, reply_thread_line: true })
    await vi.waitFor(() => { expect(threadsLayersNow()).toBe(true); expect(followUpJoinsNow()).toBe(true) }, { timeout: 5000 })
    await say('Why does the north plot cost more to water than the south one?')
    const rows = await cliTakesAndAnswers()
    bed = filedUnder(rows[0]!)
    const reply = `The north plot drains faster, so it takes more water.\n\n<walnut-card thread="${bed}" state="answered" title="North plot water cost"/>`
    expect((await stopHook(reply)).decision).toBeUndefined()
    await turnEnds(rows, reply)
    await settled(bed)
  }, 90_000)
  afterAll(async () => {
    delete process.env.WALNUT_THREAD_JOIN_SECS
    setAuditReadOverride('join', null)
    _resetOrgEnabledForTesting()
    await stopFlow()
  })

  describe(`QA r27 on the ${who}: a line with apart= and no title`, () => {
    it('his tangent leaves the sub-card it was filed on for a card of its own, with its answer and the reply\'s line, live and on a reload', async () => {
      // Round 4: his question opens a card; the reply puts it under the matter card and gives that card words too (it stays a sub-card).
      await say('How much would a soaker hose save on the north plot?')
      const r4 = await cliTakesAndAnswers()
      const sub = filedUnder(r4[0]!)
      expect(sub).not.toBe(bed)
      const reply4 = `The north plot still drains faster than the south one.\n\n<walnut-card thread="${bed}" state="answered" summary="The north plot drains faster than the south one."/>\n\nA soaker hose saves about a third.\n\n<walnut-card thread="${sub}" state="answered" under="${bed}" summary="A soaker hose would save about a third of the water."/>`
      expect((await stopHook(reply4)).decision).toBeUndefined()
      await turnEnds(r4, reply4)
      await settled(sub)
      expect((await thread(sub)).branchOf?.id).toBe(bed)
      // Round 5: another piece of work, no question: filed on the sub-card by timing.
      const tangent = 'Also renew the allotment society membership, that is a separate job.'
      await say(tangent)
      const r5 = await cliTakesAndAnswers()
      expect(filedUnder(r5[0]!)).toBe(sub)
      const reply5 = `I will renew the membership this week.\n\n<walnut-card thread="${sub}" state="answered" under="${bed}" apart="renewing the membership is a separate job"/>`
      expect((await stopHook(reply5)).decision).toBeUndefined()
      await turnEnds(r5, reply5)
      await vi.waitFor(async () => expect((await holding(tangent))?.id).not.toBe(sub), { timeout: 20_000, interval: 200 })
      const own = (await holding(tangent))!
      // A card of its own on this chat's node, under the card the line named, his tangent alone on it, answered by the reply.
      expect(own.id).not.toBe(bed)
      expect(own.messages.map((m) => m.text)).toEqual([tangent])
      await vi.waitFor(async () => {
        const t = await thread(own.id)
        expect(t.state).toBe('answered')
        expect(t.branchOf?.id).toBe(bed)
        // His tangent's answer, as the Threads page reads it.
        const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
        const page = ((await res.json()) as { threads: Array<{ id: string; messages: Array<{ answer?: { text?: string } }> }> }).threads
        expect(page.find((x) => x.id === own.id)?.messages[0]?.answer?.text ?? '').toContain('renew the membership')
      }, { timeout: 20_000, interval: 200 })
      const left = await thread(sub)
      expect(left.messages.some((m) => m.text === tangent)).toBe(false)
      expect(left.apartOut?.map((e) => e.to)).toEqual([own.id])
      // The reply's card line opens his tangent's card, never the card it left (the history route: a reload, and what a live read of the rows gets).
      await vi.waitFor(async () => expect(await drawn()).toEqual([own.id]), { timeout: 20_000, interval: 300 })
      // Walnut's later reads leave it there.
      await new Promise((r) => setTimeout(r, 6000))
      expect((await holding(tangent))?.id).toBe(own.id)
    }, 150_000)

    // The user's Threads rule (r27 item 1): with under= the tangent is a sub-card under that matter card (above); another matter,
    // title= and apart= with no under=, is its own top card. Round 6 places his new question as another matter the same way.
    it('a line with title= and apart= and no under= gives his tangent its own top card, with its answer and the reply\'s line', async () => {
      await say('Which mulch suits the south plot best?')
      const r6 = await cliTakesAndAnswers()
      const mulch = filedUnder(r6[0]!)
      const reply6 = `Bark mulch suits the south plot.\n\n<walnut-card thread="${mulch}" state="answered" title="South plot mulch" apart="mulching is another matter than the water cost"/>`
      const stop6 = await stopHook(reply6)
      expect(stop6.decision, stop6.reason).toBeUndefined()
      await turnEnds(r6, reply6)
      await settled(mulch)
      expect((await thread(mulch)).branchOf).toBeUndefined()
      // Another piece of work, no question: filed on the mulch card by timing.
      const tangent = 'Also clear out the shed gutters, that is a separate job.'
      await say(tangent)
      const r7 = await cliTakesAndAnswers()
      expect(filedUnder(r7[0]!)).toBe(mulch)
      const reply7 = `I will clear the gutters on Saturday.\n\n<walnut-card thread="${mulch}" state="answered" title="Shed gutters" apart="clearing the gutters is a separate job"/>`
      const stop7 = await stopHook(reply7)
      expect(stop7.decision, stop7.reason).toBeUndefined()
      await turnEnds(r7, reply7)
      await vi.waitFor(async () => expect((await holding(tangent))?.id).not.toBe(mulch), { timeout: 20_000, interval: 200 })
      const own = (await holding(tangent))!
      expect(own.messages.map((m) => m.text)).toEqual([tangent])
      await vi.waitFor(async () => {
        const t = await thread(own.id)
        expect(t.state).toBe('answered')
        expect(t.branchOf, 'a top card, under nothing').toBeUndefined()
        const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
        const page = ((await res.json()) as { threads: Array<{ id: string; messages: Array<{ answer?: { text?: string } }> }> }).threads
        expect(page.find((x) => x.id === own.id)?.messages[0]?.answer?.text ?? '').toContain('clear the gutters')
      }, { timeout: 20_000, interval: 200 })
      expect((await thread(mulch)).apartOut?.map((e) => e.to)).toEqual([own.id])
      await vi.waitFor(async () => expect(await drawn()).toEqual([own.id]), { timeout: 20_000, interval: 300 })
    }, 150_000)
  })
}
