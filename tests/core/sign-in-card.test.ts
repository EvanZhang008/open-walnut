/**
 * The sign-ins he owes show as one card on the main agent's Threads, one thing with their letters
 * (human-inbox/sign-in-card.ts). 2026-12-24: a warning letter lay unread two nights in a row while he
 * worked in his chats and Threads all evening, and both certificates ran out.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { wipeInbox } from '../helpers/wipe-inbox.js'
vi.mock('../../src/constants.js', () => createMockConstants('sign-in-card', { IS_EPHEMERAL: true }))
const push = vi.hoisted(() => ({ entered: [] as string[] }))
vi.mock('../../src/core/push/thread-push.js', async (orig) => ({
  ...await orig<typeof import('../../src/core/push/thread-push.js')>(),
  onThreadsEnteredNeeds: async (_task: string, threads: { id: string }[]) => { push.entered.push(...threads.map((t) => t.id)); return [] },
}))
import { WALNUT_HOME } from '../../src/constants.js'
import { saveConfig } from '../../src/core/config-manager.js'
import { getLetter, narrowSignIn, sendLetterOnce, setLetterState } from '../../src/core/human-inbox/store.js'
import { endedCard, isSignInCard, shownCard, signInCardId, syncSignInCard } from '../../src/core/human-inbox/sign-in-card.js'
import { refreshSignInLetters } from '../../src/core/human-inbox/sign-in-refresh.js'
import { clearRenewedSignIns } from '../../src/core/human-inbox/sign-in-renewed.js'
import { startLetterThreads } from '../../src/core/human-inbox/letter-threads.js'
import { SSH_CERT_EXPIRY } from '../../src/core/human-inbox/walnut-letters/ssh-cert-expiry.js'
import { ensureMainTask } from '../../src/core/org/org-store.js'
import { forgetThreadsRequests, setThreadsRequests } from '../../src/core/org/thread-requests-switch.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const HOUR = 3_600_000
const HINT = 'run acmelogin on the Mac'
const ZONE_WAS = process.env.TZ
beforeAll(() => { process.env.TZ = 'America/Los_Angeles' })
afterAll(() => { process.env.TZ = ZONE_WAS; forgetThreadsRequests() })

const config = (on = true) => saveConfig({ experimental: { letters_as_threads: on }, ssh_login_hint: HINT, session: { reply_language: 'Talk to the user in English.' },
  hosts: { cloudbox: { hostname: 'box.example.test', label: 'Cloud workstation', user: 'dev' } } } as never)
let main = ''
beforeEach(async () => {
  await wipeInbox(WALNUT_HOME)
  await config()
  // His threads are kept as requests: the card's post has replies of its own.
  setThreadsRequests(true)
  main = (await ensureMainTask()).id
  push.entered.length = 0
})
const cards = async (): Promise<OrgThread[]> => (await readThreads(main)).threads.filter(isSignInCard)
const open = async () => (await cards()).filter((t) => !t.closed)
const sendMac = async (expiresAt: number) => (await sendLetterOnce({
  ...SSH_CERT_EXPIRY.render('en', { hosts: ['Cloud workstation'], expiresAt, now: Date.now(), hint: HINT }), type: 'review',
  credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt }, sender: { sessionId: 'external', host: 'local' },
}, { opKey: `ssh-cert-expiry:${expiresAt}`, quiet: true })).letter
const sendBox = async (expiresAt: number) => (await sendLetterOnce({ subject: 'cloudbox runs out tonight', type: 'review',
  markdown: 'Checked.\n\n- cloudbox: on cloudbox run `acmelogin -o -s` once.\n- Mac: on the Mac run acmelogin.',
  credentialAsk: { host: 'cloudbox', kind: 'ssh-certificate', expiresAt, also: [{ host: '__local__', kind: 'ssh-certificate' }] }, sender: { sessionId: 'external' } }, { quiet: true })).letter
/** A sign-in of another kind on another machine: a letter of its own. */
const sendOther = async () => (await sendLetterOnce({ subject: 'Sign in on cloudbox', type: 'review', markdown: '- cloudbox: run `acmelogin -o -s`', credentialAsk: { host: 'cloudbox', kind: 'login', expiresAt: Date.now() + 4 * HOUR }, sender: { sessionId: 'external' } }, { quiet: true })).letter
/** The words his card's boxes hold, as stored. */
const posts = (t: OrgThread) => ((t.opener as { replies?: { text: string }[] }).replies ?? []).map((r) => r.text)
const edit = (id: string, patch: Partial<OrgThread>) => writeThreadsFor(main, (cur) => ({
  file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ...patch } : t)) }, out: undefined, changed: { kind: 'updated', threadId: id },
}))

/** The clock moves past his press, which the next letter must be newer than. */
const later = () => { const from = Date.now(); return vi.waitFor(() => expect(Date.now()).toBeGreaterThan(from + 2), { interval: 1 }) }

describe('the sign-ins he owes, one card on the main agent\'s Threads', () => {
  it('opens before the expiry, takes the second machine, says when it ran out, and goes when the last one is signed in; no push', async () => {
    const soon = Date.now() + 3 * HOUR
    const letter = await sendMac(soon)
    await syncSignInCard()
    let [card] = await open()
    expect(card).toMatchObject({ id: signInCardId(letter.id), state: 'needs', opener: { from: 'letter', ref: letter.id } })
    expect(card!.title).toBe((await getLetter(letter.id))!.subject)
    expect(card!.ask).toBe(card!.title)
    expect(card!.reply).toMatch(/^What stops without it: [\s\S]+run `acmelogin` there \(SSH certificate runs out .+\)/)
    expect(card).toMatchObject({ latest: expect.stringMatching(/^Sign in once; runs out /), latestCut: false, description: expect.stringContaining('Done when: ') })
    const asked = card!.replyAt

    expect((await sendBox(soon + 1000)).id).toBe(letter.id)
    await syncSignInCard()
    expect(await open()).toHaveLength(1);
    [card] = await open()
    // One post, what is owed now: the words before it do not stay beside it.
    expect(posts(card!)).toEqual([card!.reply])
    expect(card!.reply).toMatch(/1\. \*\*.+`acmelogin`[\s\S]+2\. \*\*Cloud workstation\*\*: run `acmelogin -o -s` there/)

    await refreshSignInLetters({ now: soon + 60_000 });
    [card] = await open()
    expect(card!.title).toMatch(/^SSH certificate ran out/)
    expect(card!.reply).toMatch(/^Stopped now: /)
    expect(card!.replyAt).toBe(asked)
    expect(posts(card!)).toEqual([card!.reply])

    await narrowSignIn(letter.id, { host: '__local__', kinds: ['ssh-certificate'] }, () => null)
    await syncSignInCard();
    [card] = await open()
    expect(card!.reply).toMatch(/\n\*\*Cloud workstation\*\*/)
    const said = posts(card!)
    await setLetterState(letter.id, 'archived', true)
    await syncSignInCard()
    expect(await open()).toHaveLength(0)
    // Its end stands beside what it said, never in its place.
    expect(posts((await cards())[0]!)).toEqual([...said, 'Every machine is signed in again, or its letter was closed.'])
    expect((await cards())[0]!.closed).toMatchObject({ how: 'dropped', by: 'agent', told: true })
    expect(push.entered).toEqual([])
  })
  it('two letters of one round share the card', async () => {
    const soon = Date.now() + 3 * HOUR
    await sendMac(soon)
    await sendLetterOnce({ subject: 'Sign in on cloudbox', type: 'review', markdown: '- cloudbox: run `acmelogin -o -s`', credentialAsk: { host: 'cloudbox', kind: 'login', expiresAt: soon + HOUR }, sender: { sessionId: 'external' } }, { quiet: true })
    await syncSignInCard()
    expect(await cards()).toHaveLength(1)
    expect((await cards())[0]!.reply).toMatch(/`acmelogin`[\s\S]+`acmelogin -o -s`/)
  })
  it('a card he closes closes its letter; one he wrote on or the main agent closed is left alone, never opened beside', async () => {
    const letter = await sendMac(Date.now() + 3 * HOUR)
    await syncSignInCard()
    const id = signInCardId(letter.id)
    await edit(id, { state: 'working' })
    await syncSignInCard()
    expect(await cards()).toMatchObject([{ id, state: 'working' }])
    await edit(id, { state: 'answered', closed: { how: 'dropped', at: new Date().toISOString(), by: 'agent' } })
    await syncSignInCard()
    expect(await cards()).toHaveLength(1)
    expect((await getLetter(letter.id))!.archived).toBe(false)
    await edit(id, { closed: { how: 'acked', at: new Date(Date.now() + 1000).toISOString(), by: 'human' } })
    await syncSignInCard()
    expect((await getLetter(letter.id))!.archived).toBe(true)
    expect(await open()).toHaveLength(0)
  })
  it('Acknowledge closes the letter too, once; the next expiry gets its own card', async () => {
    const first = await sendMac(Date.now() + 3 * HOUR)
    await syncSignInCard()
    await edit(signInCardId(first.id), { state: 'pending', ackedAt: new Date(Date.now() + 1).toISOString() })
    await syncSignInCard()
    expect((await getLetter(first.id))!.archived).toBe(true)
    expect(await open()).toHaveLength(0)
    expect((await cards())[0]!.closed).toMatchObject({ how: 'acked', by: 'human' })
    await later()
    const next = await sendMac(Date.now() + 20 * HOUR)
    expect(next.id).not.toBe(first.id)
    await syncSignInCard()
    expect((await open()).map((t) => t.id)).toEqual([signInCardId(next.id)])
    expect((await getLetter(next.id))!.archived).toBe(false)
  })
  it('a letter he brings back after closing its card asks on that card again', async () => {
    const letter = await sendMac(Date.now() + 3 * HOUR)
    await syncSignInCard()
    await edit(signInCardId(letter.id), { state: 'answered', closed: { how: 'acked', at: new Date(Date.now() + 1).toISOString(), by: 'human' } })
    await syncSignInCard()
    expect((await getLetter(letter.id))!.archived).toBe(true)
    await later()
    await setLetterState(letter.id, 'archived', false)
    await syncSignInCard()
    expect((await getLetter(letter.id))!.archived).toBe(false)
    expect(await open()).toMatchObject([{ id: signInCardId(letter.id), state: 'needs' }])
    expect(await cards()).toHaveLength(1)
  })
  it('a card of an ended expiry he still talks on does not hold back the next one', async () => {
    const first = await sendMac(Date.now() + 3 * HOUR)
    await syncSignInCard()
    await edit(signInCardId(first.id), { state: 'working' })
    await setLetterState(first.id, 'archived', true)
    const next = await sendMac(Date.now() + 20 * HOUR)
    await syncSignInCard()
    expect((await cards()).map((t) => [t.id, t.state])).toEqual([[signInCardId(first.id), 'working'], [signInCardId(next.id), 'needs']])
  })
  it('a login still out the next morning stays on the card after the other one was renewed', async () => {
    const soon = Date.now() + HOUR
    const letter = await sendMac(soon)
    await sendBox(soon)
    await syncSignInCard()
    const morning = { now: Date.now() + 14 * HOUR }
    await syncSignInCard(morning)
    await clearRenewedSignIns({ host: '__local__', kinds: ['ssh-certificate'], expiredBefore: morning.now })
    await syncSignInCard(morning)
    expect((await getLetter(letter.id))!.archived).toBe(false)
    const [card] = await open()
    expect(card!.title).toMatch(/^SSH certificate ran out/)
    expect(card!.reply).toContain('**Cloud workstation**')
    expect(card!.reply).not.toContain('your Mac')
  })
  it('once he wrote on it, what the main agent asks back is left as it is, and no second card opens', async () => {
    const letter = await sendMac(Date.now() + 3 * HOUR)
    const other = await sendOther()
    await syncSignInCard()
    const id = signInCardId(letter.id)
    const talk = { ask: 'Shall I wait until ten?', reply: 'Shall I wait until ten?', options: [{ value: 'wait', label: 'Wait' }, { value: 'no', label: 'No' }],
      messages: [{ id: 'm1', text: 'can this wait', at: new Date().toISOString() }] } as Partial<OrgThread>
    await edit(id, talk)
    await refreshSignInLetters({ now: Date.now() + 4 * HOUR })
    expect(await cards()).toMatchObject([{ id, state: 'needs', reply: talk.reply, options: [{ label: 'Wait' }, { label: 'No' }] }])
    // He closes it: both letters it showed go, and only those.
    await edit(id, { state: 'answered', closed: { how: 'acked', at: new Date(Date.now() + 1).toISOString(), by: 'human' } })
    await syncSignInCard()
    expect([(await getLetter(letter.id))!.archived, (await getLetter(other.id))!.archived]).toEqual([true, true])
  })
  it('closing one card leaves the letter of a card he talks on', async () => {
    const first = await sendMac(Date.now() + 3 * HOUR)
    await syncSignInCard()
    await edit(signInCardId(first.id), { state: 'working', messages: [{ id: 'm1', text: 'can this wait', at: new Date().toISOString() }] } as Partial<OrgThread>)
    const other = await sendOther()
    await syncSignInCard()
    expect((await cards()).map((t) => t.id)).toEqual([signInCardId(first.id), signInCardId(other.id)])
    await edit(signInCardId(other.id), { state: 'answered', closed: { how: 'acked', at: new Date(Date.now() + 1).toISOString(), by: 'human' } })
    await syncSignInCard()
    expect([(await getLetter(first.id))!.archived, (await getLetter(other.id))!.archived]).toEqual([false, true])
  })
  it('an inbox that cannot be read changes nothing', async () => {
    const letter = await sendMac(Date.now() + 3 * HOUR)
    await syncSignInCard()
    const index = path.join(WALNUT_HOME, 'human-inbox', 'index.json')
    const was = await fsp.readFile(index, 'utf8')
    await fsp.writeFile(index, '{"letters": [')
    await syncSignInCard()
    expect(await open()).toMatchObject([{ id: signInCardId(letter.id) }])
    await fsp.writeFile(index, was)
  })
  it('a letter that stays open for its other words leaves the card once its sign-in was renewed', async () => {
    const letter = (await sendLetterOnce({ subject: 'Mac sign-in, and a question', type: 'review', markdown: 'On the Mac run acmelogin.', credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt: Date.now() + HOUR }, sender: { sessionId: 'external' } }, { quiet: true })).letter
    await syncSignInCard()
    expect(await open()).toHaveLength(1)
    await clearRenewedSignIns({ host: '__local__', kinds: ['ssh-certificate'], expiredBefore: Date.now() + 2 * HOUR })
    await syncSignInCard()
    expect((await getLetter(letter.id))!.archived).toBe(false)
    expect(await open()).toHaveLength(0)
  })
  it('closing the card closes its letter at once, with no letter event in between', async () => {
    const letter = await sendMac(Date.now() + 3 * HOUR)
    const follow = startLetterThreads({ firstMs: 0 })
    try {
      await vi.waitFor(async () => expect(await open()).toHaveLength(1), { timeout: 5_000 })
      await syncSignInCard()
      await edit(signInCardId(letter.id), { state: 'answered', closed: { how: 'acked', at: new Date(Date.now() + 1).toISOString(), by: 'human' } })
      await vi.waitFor(async () => expect((await getLetter(letter.id))!.archived).toBe(true), { timeout: 5_000 })
    } finally { follow.stop() }
  })
  it('an old letter opens none, and the experiment going off takes the card away', async () => {
    const letter = await sendMac(Date.now() + 3 * HOUR)
    await syncSignInCard({ now: Date.now() })
    expect(await open()).toHaveLength(1)
    await config(false)
    await syncSignInCard()
    expect(await open()).toHaveLength(0)
    expect((await getLetter(letter.id))!.archived).toBe(false)
    await config(true)
    await syncSignInCard()
    expect(await open()).toMatchObject([{ id: signInCardId(letter.id), state: 'needs' }])
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await config()
    main = (await ensureMainTask()).id
    await sendLetterOnce({ subject: 'Sign in on cloudbox', type: 'review', markdown: 'x', credentialAsk: { host: 'cloudbox', kind: 'login' }, sender: { sessionId: 'external' } }, { quiet: true })
    await syncSignInCard({ now: Date.now() + 13 * HOUR })
    expect(await cards()).toHaveLength(0)
  })
  it('written over words the main agent put on it, it keeps nothing that stood beside those', () => {
    const [at, next] = ['2026-12-24T03:00:00.000Z', '2026-12-24T04:00:00.000Z']
    const talk = {
      id: signInCardId('letter-a'), title: 'Sign in on the Mac', state: 'needs', messages: [], opener: { text: 'Sign in on the Mac', at, from: 'letter', ref: 'letter-a', by: 'agent' },
      reply: 'The start of a long note.', replyAt: at, replyWhole: 'The start of a long note. And its end.', replyKey: 'garden', replyEarlier: 'An older note.', reply_by: 'task:garden-lead', reply_sid: 'garden-session', reply_host: 'cloudbox',
      createdAt: at, updatedAt: at, by: 'agent',
    } as unknown as OrgThread
    const words = { title: 'Sign in on two machines', reply: 'On the Mac, run acmelogin.', tldr: 'Sign in on 2 machines' }
    const shown = shownCard(talk, words, ['letter-a'], next)!
    // Rewritten, it is no news: the time it was asked at stays.
    expect(shown).toMatchObject({ state: 'needs', reply: words.reply, replyAt: at, reply_by: 'agent' })
    const ended = endedCard(talk, words, next)
    expect(ended).toMatchObject({ state: 'answered', reply: words.reply, replyAt: next, reply_by: 'agent', closed: { how: 'dropped', by: 'agent' } })
    for (const t of [shown, ended]) for (const k of ['replyWhole', 'replyKey', 'replyEarlier', 'reply_sid', 'reply_host']) expect(t).not.toHaveProperty(k)
  })
  it('carries its line and description from the start, keeps them true, and leaves a description he wrote', () => {
    const at = '2026-12-25T01:40:00.000Z'
    const card = { id: signInCardId('letter-a'), title: 'Sign in', state: 'needs', messages: [], latest: 'Runs out at 20:40, waiting for you to sign in', latest_at: at, opener: { text: 'Sign in', at, from: 'letter', ref: 'letter-a', by: 'agent' }, createdAt: at, updatedAt: at, by: 'agent' } as unknown as OrgThread
    const words = { title: 'Sign in', reply: 'Run acmelogin.', tldr: 'Sign in once', description: 'The sign-in lasts a limited time.' }
    const shown = shownCard(card, words, ['letter-a'], at)!
    expect(shown).toMatchObject({ latest: 'Sign in once', description: words.description })
    expect(shownCard(shown, words, ['letter-a'], at)).toBeNull()
    expect(shownCard(shown, { ...words, tldr: 'It ran out' }, ['letter-a'], at)!.latest).toBe('It ran out')
    // Closed, the line no longer says it waits on him; asked again, it does.
    const ended = endedCard(shown, { title: 'Nothing left', reply: 'Every machine is signed in again.', tldr: 'All signed in' }, '2026-12-25T06:13:00.000Z')
    expect(ended).toMatchObject({ latest: 'All signed in', description: words.description })
    expect(shownCard(ended, words, ['letter-a'], '2026-12-25T15:11:00.000Z')!.latest).toBe('Sign in once')
    const acked = endedCard({ ...shown, state: 'pending', ackedAt: '2026-12-25T05:00:00.000Z' } as OrgThread, words, '2026-12-25T06:13:00.000Z')
    expect(acked.closed?.by).toBe('human')
    expect(acked.latest).toBeUndefined()
    const his = { ...shown, description: 'My own words.', descriptionBy: 'human' as const }
    expect(shownCard(his, words, ['letter-a'], at)).toBeNull()
    expect(shownCard(his, { ...words, title: 'Sign in now' }, ['letter-a'], at)!.description).toBe('My own words.')
  })
  it('says a long list of sign-ins once: past the length the card shows, the same words are no change', () => {
    const at = '2026-12-24T03:00:00.000Z'
    const card = { id: signInCardId('letter-a'), title: 'Sign in', state: 'needs', messages: [], opener: { text: 'Sign in', at, from: 'letter', ref: 'letter-a', by: 'agent' }, createdAt: at, updatedAt: at, by: 'agent' } as unknown as OrgThread
    const words = { title: 'Sign in on many machines', reply: Array.from({ length: 80 }, (_, i) => `- On machine ${i}, run acmelogin --host machine-${i}.`).join('\n'), tldr: 'Sign in on 80 machines' }
    const shown = shownCard(card, words, ['letter-a'], at)!
    expect(shown.replyWhole).toBe(words.reply)
    expect(shownCard(shown, words, ['letter-a'], at)).toBeNull()
  })
})
