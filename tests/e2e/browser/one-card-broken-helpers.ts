/**
 * The invented garden threads the Card view is broken on (one-card-broken.spec.ts, and the scenario of region-error-boundary.spec.ts):
 * a decision first, then every shape of a record a thread can have.
 */
import fs from 'node:fs'
import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { storedThreads } from '../../helpers/numbered-threads.js'
import { holdServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { removeTask, send, startNode } from './thread-reply-card-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_card_view']
export type Width = 1440 | 390
export interface BrokenCards { project: (w: Width) => string; clear: (request: APIRequestContext) => Promise<void> }
const idOf = (w: Width, n: number) => `th-0d${w === 390 ? 'b' : 'a'}${n}00000000`

export async function seedBrokenCards(request: APIRequestContext, widths: readonly Width[]): Promise<BrokenCards> {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  const release = await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  const leads = new Map<Width, { project: string; made: string[] }>()
  for (const w of widths) {
    const project = `One card broken ${w} ${STAMP}`, made: string[] = [], k = w === 390 ? 'b' : 'a'
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Garden', project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    leads.set(w, { project, made })
    const reply = (t: number, n: number, min: number, o: object) => ({ id: `rp-0de0000${k}${t}${n}`, name: `A${n}`, at: ago(min), filedAt: ago(min), kind: 'answer', from: 'answer', placed: true, ...o })
    const said = (t: number, n: number, min: number, o: object) => ({ id: `tm-0de0000${k}${t}${n}`, at: ago(min), text: `tell me about it, part ${n}`, via: 'chat', ...o })
    const thread = (t: number, title: string, messages: object[], o: object = {}) => ({ id: idOf(w, t), title, titled: true, state: 'answered', createdAt: ago(600), updatedAt: ago(5), messages, ...o })
    const answer = (min: number, text: string, o: object = {}) => ({ answer: { at: ago(min), text, ...o } })
    const ask = 'Mend the gate?', options = ['Mend it', 'Leave it']
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, storedThreads({ version: 1, taskId: lead, threads: [
      thread(1, 'The gate', [said(1, 1, 90, { readsNothing: true, req: 1, round: 'A', asks: 'How is the gate?', replies: [reply(1, 1, 20, { kind: 'ask', from: 'ask', text: 'It hangs.', ask, askId: `ak-0de0000${k}1`, options, userKind: 'user_own' })] })],
        { state: 'needs', ask, askId: `ak-0de0000${k}1`, needsAt: ago(20), reply: 'It hangs.', replyAt: ago(20), options: options.map((label, n) => ({ id: `o${n + 1}`, label })), userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes' }),
      // The answer stands on his message, no reply beside it: whole, in parts, and one he has read.
      thread(2, 'The drip line', [said(2, 1, 21, answer(20, 'The line drips at the far end.', { part: true }))]),
      thread(3, 'The seed tray', [said(3, 1, 21, { ...answer(20, 'The tray is sown.', { part: true }), readAt: ago(10) })], { watched: { at: ago(50), by: 'human' } }),
      thread(4, 'The rake', [said(4, 1, 80, answer(70, 'The rake is in the shed.'))]),
      // Newer than the replies of the same thread, and older.
      thread(5, 'The pond', [said(5, 1, 90, { req: 1, round: 'A', asks: 'How is the pond?', replies: [reply(5, 1, 60, { text: 'The pond is full.' })] }), said(5, 2, 30, answer(25, 'The fish are fine.'))]),
      thread(6, 'The hedge', [said(6, 1, 90, answer(85, 'The hedge is tall.')), said(6, 2, 60, { req: 2, round: 'A', asks: 'Is the hedge cut?', replies: [reply(6, 1, 30, { text: 'The hedge is cut.' }), reply(6, 2, 28, { text: 'The clippings are gone.' })] })]),
      thread(7, 'The shed', [said(7, 1, 90, { readsNothing: true, req: 1, round: 'A', asks: 'How is the shed?', replies: [reply(7, 1, 30, { text: 'The shed is dry.' })] })]),
      // A question put in other words after it was asked.
      thread(8, 'The well', [said(8, 1, 90, { readsNothing: true, req: 1, round: 'A', asks: 'How is the well?', replies: [reply(8, 1, 60, { kind: 'ask', from: 'ask', text: 'The rope is worn.', wordedAt: ago(40), ask: 'A new rope?', askId: `ak-0de0000${k}8`, options: ['Buy one', 'Splice it'], userKind: 'user_own' })] })],
        { state: 'needs', ask: 'A new rope?', askId: `ak-0de0000${k}8`, needsAt: ago(60), reply: 'The rope is worn.', replyAt: ago(40), options: ['Buy one', 'Splice it'].map((label, n) => ({ id: `o${n + 1}`, label })), userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes.' }),
    ] }))
    await startNode(request, lead)
  }
  return {
    project: (w) => leads.get(w)!.project,
    clear: async (req) => { await release(req); for (const l of leads.values()) for (const id of [...l.made].reverse()) await removeTask(req, id) },
  }
}

export const thing = (page: Page) => at(page, 'one-card-list')
export const nameOn = async (page: Page) => (await thing(page).getAttribute('data-thing'))!
export async function openBrokenCards(page: Page, cards: BrokenCards, w: Width): Promise<void> {
  await page.addInitScript(() => { (window as unknown as { __walnutTestCrashHooks: boolean }).__walnutTestCrashHooks = true })
  await preparePage(page, { width: w === 390 ? 1256 : w, height: w === 390 ? 775 : 900, theme: 'light' }, FLAGS)
  await openLead(page, cards.project(w), idOf(w, 1))
  if (w === 390) { await page.setViewportSize({ width: w, height: 844 }); await page.getByTestId('org-rail-fullscreen').first().click() }
  await at(page, 'org-threads-view-card').click()
  await expect(thing(page)).toBeVisible()
  await framesDrawn(page, 30)
}
