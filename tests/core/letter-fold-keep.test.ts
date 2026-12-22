/**
 * What a fold writes into a letter is never lost without a word (Walnut VP, 12-22):
 *   - a sign-in letter that names as many machines as one letter holds makes the next machine's ask
 *     a letter of its own and says so in a turn, instead of dropping the machine;
 *   - an older Walnut that rewrites the index (it drops credentialAsk.also and joinedOps, v0.6.50
 *     does) loses neither: fold-keep.ts fills them back, and only into the letters it dropped them from.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('letter-fold-keep', { IS_EPHEMERAL: true }))
import { WALNUT_HOME } from '../../src/constants.js'
import { sendLetterOnce, listLetters, getLetter, archiveAlertLetter } from '../../src/core/human-inbox/store.js'
import { ALSO_MAX, LETTER_ALSO_MAX, type CredentialAsk } from '../../src/core/human-inbox/credential-ask.js'
import { letterOpKey } from '../../src/core/human-inbox/walnut-letters/kind.js'
import { MAC_BATTERY_LOW as macBatteryLow } from '../../src/core/human-inbox/walnut-letters/mac-battery-low.js'

const ROOT = path.resolve(__dirname, '../..')
const INDEX = () => path.join(WALNUT_HOME, 'human-inbox', 'index.json')

beforeEach(async () => {
  // A write the last test's events started (a reply's delivery) can land after the wipe and put that
  // test's letters back: wipe until a read finds none.
  for (let i = 0; i < 5; i++) {
    await listLetters().catch(() => {})
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    const [open, closed] = await Promise.all([listLetters(), listLetters({ archived: true })])
    if (!open.letters.length && !closed.letters.length) break
  }
})

const hosts = (from: number, n: number) => Array.from({ length: n }, (_, i) => `box-${String(from + i).padStart(2, '0')}`)
function signIn(own: string, others: string[], subject: string) {
  const ask: CredentialAsk = { host: own, kind: 'login', ...(others.length ? { also: others.map((host) => ({ host, kind: 'login' as const })) } : {}) }
  return sendLetterOnce({ subject, type: 'review', markdown: `Sign in again on ${own}.`, credentialAsk: ask, sender: { sessionId: `s-${subject}`, taskId: `t-${subject}` } }, { quiet: true })
}

/** What an older Walnut writes back: every letter without the two fields it does not know, another stamp. */
async function rewriteAsAnOlderWalnut(): Promise<void> {
  const raw = JSON.parse(await fsp.readFile(INDEX(), 'utf-8'))
  for (const l of raw.letters) {
    delete l.joinedOps
    if (l.credentialAsk) delete l.credentialAsk.also
  }
  delete raw.foldsKept
  raw.lastUpdated = new Date(Date.now() + 1000).toISOString()
  await fsp.writeFile(INDEX(), JSON.stringify(raw, null, 2))
}

describe('a full sign-in letter never drops a machine without a word', () => {
  it('the ask past what one letter holds is a letter of its own, and the full letter says which machines and where', async () => {
    const first = await signIn('__local__', hosts(1, ALSO_MAX), 'round-1')
    let held = 1 + ALSO_MAX
    let n = 2
    while (held + ALSO_MAX <= LETTER_ALSO_MAX + 1) {
      const sent = await signIn('__local__', hosts(held, ALSO_MAX), `round-${n++}`)
      expect(sent.letter.id).toBe(first.letter.id)
      held += ALSO_MAX
    }
    const before = await getLetter(first.letter.id)
    const turns = before!.thread.length
    // One more round than it holds: never folded in part.
    const past = hosts(held, ALSO_MAX)
    const own = await signIn('__local__', past, 'round-past')
    expect(own.letter.id).not.toBe(first.letter.id)
    expect(own.duplicate).toBe(false)
    const after = await getLetter(first.letter.id)
    expect(after!.thread).toHaveLength(turns + 1)
    const note = after!.thread.at(-1)!.text
    for (const h of past) expect(note).toContain(h)
    expect(note).toContain('round-past')
    expect([after!.credentialAsk!.host, ...after!.credentialAsk!.also!.map((s) => s.host)]).toHaveLength(held)
    // It asks only what the full letter does not: the Mac stays asked in the full letter alone.
    const newer = await getLetter(own.letter.id)
    expect([newer!.credentialAsk!.host, ...newer!.credentialAsk!.also!.map((s) => s.host)]).toEqual(past)
  })

  it('the send cap is one number everywhere a send is checked', () => {
    for (const file of ['src/core/human-inbox/letter-check.ts']) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf-8')
      expect(src, file).toContain(`r.also.length > ${ALSO_MAX}`)
    }
    expect(fs.readFileSync(path.join(ROOT, 'src/ops/human-inbox.ts'), 'utf-8')).toContain('.max(ALSO_MAX)')
  })
})

describe('an older Walnut rewriting the index loses no fold', () => {
  it('a round letter keeps its other machines, and an alert that joined a letter is still found there', async () => {
    const round = await signIn('cloudbox', ['__local__'], 'round')
    const agent = await sendLetterOnce({ subject: macBatteryLow.matter && 'same' in macBatteryLow.matter ? macBatteryLow.matter.samples[0]! : '', type: 'review', markdown: 'Details below.',
      sender: { sessionId: 'session-agent', taskId: 'task-agent' } }, { quiet: true })
    const r = macBatteryLow.render('en', macBatteryLow.samples[0])
    const opKey = letterOpKey(macBatteryLow.id, 'episode-1')
    const alert = () => sendLetterOnce({ subject: r.subject, type: macBatteryLow.type, markdown: r.markdown, sender: { sessionId: 'external', host: 'local' } }, { opKey, quiet: true })
    expect((await alert()).letter.id).toBe(agent.letter.id)
    expect((await getLetter(agent.letter.id))?.thread).toHaveLength(1)

    await rewriteAsAnOlderWalnut()

    const kept = await getLetter(round.letter.id)
    expect(kept?.credentialAsk?.also?.map((s) => s.host)).toEqual(['__local__'])
    // Its retry adds nothing again, and a write by this Walnut makes the index whole once more.
    expect((await alert()).letter.id).toBe(agent.letter.id)
    expect((await getLetter(agent.letter.id))?.thread).toHaveLength(1)
    // The Mac renewed: the round letter keeps the dev box, as before the rewrite.
    expect(await archiveAlertLetter({ letterId: round.letter.id, opKey: 'other-op' }, { done: { host: '__local__' }, reason: 'Done.' })).toBe('narrowed')
    const narrowed = await getLetter(round.letter.id)
    expect(narrowed?.archived).toBe(false)
    expect(narrowed?.credentialAsk).toEqual({ host: 'cloudbox', kind: 'login' })
    // What this Walnut narrowed stays narrowed: the keep follows its own writes.
    const raw = JSON.parse(await fsp.readFile(INDEX(), 'utf-8'))
    expect(raw.letters.find((l: { id: string }) => l.id === agent.letter.id).joinedOps).toEqual([opKey])
    expect((await getLetter(round.letter.id))?.credentialAsk).toEqual({ host: 'cloudbox', kind: 'login' })
  })

  it('an index this Walnut wrote is read as it is: a narrowing by another process stays', async () => {
    const round = await signIn('cloudbox', ['__local__'], 'round')
    // Another process narrowed it (its index carries the mark); this one still holds the older keep.
    const raw = JSON.parse(await fsp.readFile(INDEX(), 'utf-8'))
    expect(raw.foldsKept).toBe(true)
    delete raw.letters.find((x: { id: string }) => x.id === round.letter.id).credentialAsk.also
    raw.lastUpdated = new Date(Date.now() + 1000).toISOString()
    await fsp.writeFile(INDEX(), JSON.stringify(raw, null, 2))
    expect((await getLetter(round.letter.id))?.credentialAsk).toEqual({ host: 'cloudbox', kind: 'login' })
    await sendLetterOnce({ subject: 'Unrelated note', type: 'review', markdown: 'x', sender: { sessionId: 's-x' } }, { quiet: true })
    expect((await getLetter(round.letter.id))?.credentialAsk).toEqual({ host: 'cloudbox', kind: 'login' })
  })

  it('fills only the letters it kept, and never an ask that changed its machine', async () => {
    const round = await signIn('cloudbox', ['__local__'], 'round')
    const raw = JSON.parse(await fsp.readFile(INDEX(), 'utf-8'))
    const l = raw.letters.find((x: { id: string }) => x.id === round.letter.id)
    l.credentialAsk = { host: 'otherbox', kind: 'login' }
    delete raw.foldsKept
    raw.lastUpdated = new Date(Date.now() + 1000).toISOString()
    await fsp.writeFile(INDEX(), JSON.stringify(raw, null, 2))
    expect((await getLetter(round.letter.id))?.credentialAsk).toEqual({ host: 'otherbox', kind: 'login' })
    expect((await listLetters()).letters.find((x) => x.id === round.letter.id)?.credentialAsk).toEqual({ host: 'otherbox', kind: 'login' })
  })
})
