/**
 * Words that put a decision to the user are that decision's message, never a second message beside it:
 * stored once however the card is opened, one status always, never acknowledged when he pressed nothing, and a
 * merge brings that one message with its decision (src/core/org/thread-requests.ts postReplies and postAsk,
 * thread-status5.ts `ended`, thread-message-numbers.ts carryFirstPosts).
 *
 * The guard at the end fails when a new place opens a card: give it a case in WAYS, or say why it asks nothing.
 * Invented garden data. Real: the store in both its forms, the letter, Board choice and sign-in cards. Mocked: constants.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-message-decision'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { isSignInCard, syncSignInCard } from '../../../src/core/human-inbox/sign-in-card.js'
import { sendLetter } from '../../../src/core/human-inbox/store.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { askScopeOf } from '../../../src/core/org/ask-threads.js'
import { choiceOutcome, choiceThreadId, openChoiceThread } from '../../../src/core/org/choice-thread-model.js'
import { settleHeldInWords } from '../../../src/core/org/held-his-words.js'
import { writeHeldThread } from '../../../src/core/org/held-threads.js'
import { setAskThreads } from '../../../src/core/org/keeps-threads.js'
import { letterThreadId, openLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { ensureMainTask } from '../../../src/core/org/org-store.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'
import { withHeldAsk } from '../../../src/core/org/thread-report-ask.js'
import { validReplies, wasQuestion, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { DECISION_KEY, status5Of, type Status5 } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

const N = 'node-one-message'
const BY = `task:${N}` as const
const now = () => new Date().toISOString()
const OPTIONS = [{ label: 'Peas', detail: 'I sow peas' }, { label: 'Beans', detail: 'I sow beans' }]
const KIND = { user_kind: 'user_own', user_kind_why: 'He asked to choose the seeds himself' }
const WHY = 'The north bed is dug and both seeds are on the bench. I recommend the peas, since the soil is still cold; after your pick I sow it.'
const MORE = `${WHY}\n\n- the peas are from last year\n- the beans are new`
const ASK = { id: 'ask-seeds001', ask: 'Which seeds?', more: MORE, options: [{ id: 'a', label: 'Peas' }, { id: 'b', label: 'Beans' }] }
/** The task as its report left it: its item says the detail on one line, cut short. */
const taskAsking = (detail = `${MORE.replace(/\s+/g, ' ').slice(0, 90)}\u2026`) => ({
  id: N, status_report: { state: 'needs', ask: ASK.ask, ask_id: ASK.id, at: now() },
  user_status: { state: 'needs', source: 'session', ask: ASK.ask, at: now(), actions: [{ id: ASK.id, kind: 'ask', summary: ASK.ask, detail, options: ASK.options }] },
})

const threads = async (node = N) => (await store.readThreads(node)).threads
const card = async (id: string, node = N): Promise<OrgThread> => (await threads(node)).find((t) => t.id === id)!
const s5 = (t: OrgThread): Status5 => status5Of(t as never, Date.now())
type Post = { id: string; text: string; at: string; replies?: ThreadReply[] }
const postOf = (t: OrgThread) => t.opener as unknown as Post
/** Every message the card stores: the first post's replies, his messages' replies. */
const kept = (t: OrgThread): ThreadReply[] => [t.opener, ...t.messages].flatMap((x) => validReplies((x as { replies?: unknown } | undefined)?.replies as never))
const asHeld = (t: OrgThread, task: unknown = taskAsking()): OrgThread => withHeldAsk(task as never, [t])[0]!
const reported = async (ask: typeof ASK | null = ASK) => store.placeTaskAsk(N, ask as never, askScopeOf({ id: N } as never))

interface Way { open: () => Promise<{ id: string; node?: string }>; read?: (t: OrgThread) => OrgThread }
const byNode = (more: object) => async () => ({ id: (await store.openNodeThread(N, { from: 'node', title: 'Seeds', state: 'needs', ...KIND, options: OPTIONS, ...more } as never, BY)).id })
/** Every way a card opens with a question. */
const WAYS: Record<string, Way> = {
  'a decision letter': { open: async () => {
    const id = letterThreadId('lt-1')
    await writeHeldThread(N, id, (c) => openLetterThread(c, { letter: { id: 'lt-1', task: N, subject: 'Which seeds?', detail: WHY, options: [{ id: 'a', label: 'Peas' }, { id: 'b', label: 'Beans' }], createdAt: Date.now() }, by: BY, at: now() } as never))
    return { id }
  } },
  'a Board choice': { open: async () => {
    const id = choiceThreadId('garden', 'c1')
    await writeHeldThread(N, id, (c) => openChoiceThread(c, { choice: { board: 'garden', id: 'c1', title: 'Which seeds?', options: [{ value: 'a', label: 'Peas' }, { value: 'b', label: 'Beans' }] }, by: BY, at: now() } as never))
    return { id }
  } },
  'a Board choice its node explains after': { open: async () => {
    const { id } = await WAYS['a Board choice']!.open()
    await store.patchThread(N, id, { state: 'needs', decision: 'same', ...KIND, ask: 'Which seeds?', reply: `**Which seeds?** ${WHY}` } as never, BY)
    return { id }
  } },
  'a card with a line of its own over the explanation': { open: byNode({ text: 'Which seeds go into the north bed? The bench is full.', reply: WHY, ask: 'Which seeds?' }) },
  'a card with the explanation only': { open: byNode({ text: WHY, ask: 'Which seeds?' }) },
  'a card that names no question': { open: byNode({ text: WHY, reply: WHY }) },
  'the task\'s own question': { open: async () => { await reported(); return { id: (await threads())[0]!.id } }, read: (t) => asHeld(t) },
  'the sign-in card': { open: async () => {
    const node = (await ensureMainTask()).id
    await sendLetter({ subject: 'Set a new greenhouse door code', type: 'review', markdown: 'It has run out.', sender: { sessionId: 'external', host: 'local' }, credentialAsk: { host: '__local__', kind: 'login' } } as never)
    await syncSignInCard()
    return { id: (await threads(node)).find((t) => isSignInCard(t) && !t.closed)!.id, node }
  } },
}

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['the JSON files', false], ['the database', true]] as const)('one message with its decision, on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
    _resetThreadsBackendForTesting(onDb)
    await refreshPromptInputs()
    setAskThreads(true)
    setAnswerBeforeAsk(true)
  })

  it.each(Object.keys(WAYS))('%s: stored once, and its words wait with the decision', async (way) => {
    const { id, node } = await WAYS[way]!.open()
    const t = await card(id, node)
    expect(kept(t), 'one message').toHaveLength(1)
    expect(kept(t)[0]).toMatchObject({ name: 'A1', kind: 'ask' })
    const s = s5((WAYS[way]!.read ?? ((x) => x))(t))
    expect(s.boxes).toEqual({ [DECISION_KEY]: 'decide' })
    expect(new Set(Object.values(s.messages))).toEqual(new Set(['decide']))
    expect(s.messages[postOf(t).id], 'the first post by its own id').toBe('decide')
    expect(s.ended).toBeUndefined()
  })

  it('taken back, it is history and not acknowledged by him', async () => {
    const { id } = await WAYS['a card with the explanation only']!.open()
    await store.patchThread(N, id, { outdated: 'The yard has one already.' } as never, BY)
    const t = await card(id)
    const s = s5(t)
    expect(s.ended).toMatchObject({ opener: 'history', [postOf(t).id]: 'history', [kept(t)[0]!.id!]: 'history' })
    expect(Object.values(s.boxes)).not.toContain('decide')
    expect(Object.values(s.boxes)).not.toContain('read')
  })

  it('replaced by a new question that names it, it is history while the new one waits', async () => {
    const { id } = await WAYS['a card with a line of its own over the explanation']!.open()
    await store.patchThread(N, id, { state: 'needs', ask: 'Which bed for the beans?', reply: 'Both beds are dug. I recommend the left one since it is dry; after your pick I sow.', options: [{ label: 'Left', detail: 'sow the left bed' }, { label: 'Right', detail: 'sow the right bed' }], supersedes: [(await card(id)).askId], ...KIND } as never, BY)
    const t = await card(id)
    const s = s5(t)
    expect(kept(t)).toHaveLength(2)
    expect(s.messages[kept(t)[1]!.id!]).toBe('decide')
    expect(s.ended).toMatchObject({ opener: 'history', [kept(t)[0]!.id!]: 'history' })
    expect(s.ended).not.toHaveProperty([kept(t)[1]!.id!])
  })

  it.each(['a card with the explanation only', 'the task\'s own question'])('%s: his pick makes its words Replied', async (way) => {
    const { id } = await WAYS[way]!.open()
    const ask_id = (await card(id)).askId ?? ASK.id
    await store.fileThreadMessage(N, { text: 'Peas', via: 'follow-up', threadId: id, at: now(), chose: { ask_id, label: 'Peas' }, answers: { ask_id } } as never)
    const t = await card(id)
    const s = s5(asHeld(t, null))
    expect(s.ended).toMatchObject({ opener: 'replied', [postOf(t).id]: 'replied', [kept(t)[0]!.id!]: 'replied' })
    expect(Object.values(s.boxes)).not.toContain('read')
  })

  /** He answers in words of his own, by the door of each kind of card. */
  const HIS = 'Ask the neighbour first, she may want them'
  const inWords: Record<string, (id: string) => Promise<unknown>> = Object.fromEntries(Object.keys(WAYS).filter((w) => w !== 'the sign-in card').map((w) => [w, async (id: string) => {
    const at = now(), kind = w === 'a decision letter' ? 'letter' : w.startsWith('a Board choice') ? 'choice' : null
    if (!kind) return store.fileThreadMessage(N, { text: HIS, via: 'follow-up', threadId: id, at } as never)
    const end = kind === 'choice' ? choiceOutcome({ option: '', text: HIS }) : { kind: 'his' as const, words: `You wrote back: \u201c${HIS}\u201d` }
    return writeHeldThread(N, id, (cur) => { const done = settleHeldInWords(cur, id, kind, end, { text: HIS, at, key: 'his-1' }, now()); return done && { file: done.file, changed: 'settled' as const } })
  }]))

  it.each(Object.keys(inWords))('%s: his own words are kept as his reply on the decision\'s message, and it reads Replied', async (way) => {
    const { id } = await WAYS[way]!.open()
    const asked = kept(await card(id))[0]!
    await inWords[way]!(id)
    const t = await card(id)
    const its = kept(t).filter((r) => r.kind === 'ask')
    expect(its, 'one message asked it').toHaveLength(1)
    expect(its[0]).toMatchObject({ id: asked.id, text: asked.text, acted: { how: 'reply', ended: true } })
    expect(its[0]!.acted).not.toHaveProperty('pick')
    if (asked.choices) expect(its[0]!.choices, 'with the choices it asked with').toEqual(asked.choices)
    const s = s5(asHeld(t, null))
    expect(s.ended).toMatchObject({ opener: 'replied', [asked.id!]: 'replied' })
    expect(Object.values(s.messages)).not.toContain('read')
    expect(Object.values(s.messages)).not.toContain('decide')
  })

  it('answered in words before they were kept so, it reads Replied too', async () => {
    const { id } = await WAYS['a card with the explanation only']!.open()
    await inWords['a card with the explanation only']!(id)
    const t = await card(id)
    const was = (acted: object): OrgThread => ({ ...t, opener: { ...t.opener!, replies: kept(t).map((r) => ({ ...r, acted })) } }) as never
    expect(s5(was({ at: now(), how: 'choice' })).ended).toMatchObject({ opener: 'replied' })
    expect(s5(was({ at: now(), how: 'legacy' })).ended).toMatchObject({ opener: 'replied' })
  })

  it('a result he acknowledged himself still reads acknowledged', async () => {
    const id = (await store.openNodeThread(N, { from: 'node', title: 'Beds', text: 'The south bed is dug.', state: 'answered', reply: 'The south bed is dug.' } as never, BY)).id
    await store.patchThread(N, id, { ack_replies: [{ req: (postOf(await card(id)) as never as { req: number }).req, name: 'A1' }] } as never, 'human')
    const s = s5(await card(id))
    expect(s.ended).toBeUndefined()
    expect(Object.values(s.boxes)).not.toContain('read')
  })

  it('a question his own press is kept on reads acknowledged: he did press', async () => {
    const { id } = await WAYS['a card with the explanation only']!.open()
    await store.patchThread(N, id, { outdated: 'The yard has one already.' } as never, BY)
    const t = await card(id)
    const pressed = { ...t, opener: { ...t.opener!, replies: kept(t).map((r) => ({ ...r, acted: { at: now(), how: 'ack' } })) } } as never as OrgThread
    expect(s5(pressed).messages[postOf(t).id]).toBe('acknowledged')
    expect(s5(pressed).ended).toBeUndefined()
  })

  it('words that ask nothing stay a message of their own beside a question asked later', async () => {
    const id = (await store.openNodeThread(N, { from: 'node', title: 'Beds', text: 'The south bed is dug.', state: 'answered', reply: 'The south bed is dug.' } as never, BY)).id
    await store.patchThread(N, id, { state: 'needs', ask: 'Which seeds?', reply: WHY, options: OPTIONS, ...KIND } as never, BY)
    const s = s5(await card(id))
    expect(s.boxes).toMatchObject({ opener: 'read', [DECISION_KEY]: 'decide' })
    expect(s.ended).toBeUndefined()
  })

  describe('the card Walnut opens for the task\'s question', () => {
    /** As it was stored before: its first post as plain words, unread. */
    const older = (t: OrgThread): OrgThread => ({ ...t, opener: { ...t.opener!, replies: [{ name: 'A1', at: postOf(t).at, filedAt: postOf(t).at, kind: 'update', text: postOf(t).text, from: 'opener' }] } }) as never

    it('says the whole explanation where the item\'s is cut short, and both where they differ', async () => {
      const { id } = await WAYS['the task\'s own question']!.open()
      const t = await card(id)
      const more = (x: OrgThread) => (x as never as { heldAsk: { more?: string } }).heldAsk.more
      expect(more(asHeld(t))).toBe(MORE)
      const grown = asHeld(t, taskAsking(`${MORE}\nThe shop closes at five.`))
      expect([more(grown), postOf(grown).text]).toEqual([`${MORE}\nThe shop closes at five.`, `${MORE}\nThe shop closes at five.`])
      const other = asHeld(t, taskAsking('The beans have sprouted since: choose today.'))
      expect(more(other)).toBe('The beans have sprouted since: choose today.')
      expect(postOf(other).text).toBe(MORE)
      expect(s5(other).boxes).toEqual({ [DECISION_KEY]: 'decide' })
    })

    it('one stored before reads the same, waiting and taken back, with nothing rewritten', async () => {
      const { id } = await WAYS['the task\'s own question']!.open()
      const t = older(await card(id))
      expect(s5(asHeld(t)).boxes).toEqual({ [DECISION_KEY]: 'decide' })
      const { reportAsk: _gone, ...back } = t
      const s = s5(back as OrgThread)
      expect(s.ended).toMatchObject({ opener: 'history' })
      expect(Object.values(s.boxes)).not.toContain('read')
    })

    it('a card that took the question in by a merge keeps its own first words as they are', async () => {
      const kept = (await store.openNodeThread(N, { from: 'node', title: 'Beds', text: 'The south bed is dug.', state: 'answered', reply: 'The south bed is dug.' } as never, BY)).id
      const t = { ...(await card(kept)), askThread: { id: ASK.id, at: '2026-01-02T00:00:00.000Z' }, reportAsk: { id: ASK.id, at: now(), ask: ASK.ask }, was: ['th-gone'] } as never as OrgThread
      expect(s5(asHeld(t)).boxes).toMatchObject({ opener: 'read' })
    })
  })

  describe('a merge', () => {
    /** A card older than the task's own, which asks him the same or nothing. */
    async function pair(how: 'his request' | 'his request, asking' | 'the node\'s card, asking') {
      const long = new Date(Date.now() - 86_400_000).toISOString()
      const into = how === 'the node\'s card, asking' ? (await WAYS['a card with a line of its own over the explanation']!.open()).id
        : (await store.fileThreadMessage(N, { text: 'What about the north bed?', via: 'chat', at: long } as never)).thread.id
      if (how === 'his request, asking') await store.patchThread(N, into, { state: 'needs', ask: 'Which seeds go in?', reply: WHY, options: OPTIONS, ...KIND } as never, BY)
      // The question gets a card of its own, as when the older one did not take it (2026-12-25).
      const { fresh } = await store.writeThreadsFor(N, (cur) => {
        const alone = store.askThreadsPlaced(N, { ...cur, threads: [] }, ASK as never, now(), undefined, askScopeOf({ id: N } as never))
        return { file: { ...cur, threads: [...cur.threads, ...alone.threads] }, out: { fresh: alone.threads[0]!.id }, changed: { kind: 'opened', threadId: alone.threads[0]!.id } }
      })
      return { into, fresh }
    }

    it.each(['his request, asking', 'the node\'s card, asking'] as const)('into %s: one message waits, none is an update, no words are lost', async (how) => {
      const { into, fresh } = await pair(how)
      const before = await card(fresh)
      await store.mergeThread(N, fresh, into, BY, { sameDecision: true } as never)
      const t = await card(into)
      const s = s5(asHeld(t))
      const its = kept(t).filter((r) => r.text === MORE)
      expect(its, 'its words once').toHaveLength(1)
      expect(wasQuestion(its[0]!)).toBe(true)
      expect(kept(t).filter((r) => s.messages[r.id!] === 'decide')).toHaveLength(1)
      expect(Object.values(s.messages)).not.toContain('read')
      expect(Object.values(s.boxes)).not.toContain('read')
      expect(kept(t).some((r) => r.text.includes(WHY) && r.text !== MORE), 'the kept card\'s own words').toBe(true)

      // Taken back, the question is on its own card again, once, as it was.
      await splitBack(N, into, fresh, 'human')
      expect(kept(await card(into)).some((r) => r.text === MORE)).toBe(false)
      const home = await card(fresh)
      expect(postOf(home).text).toBe(postOf(before).text)
      expect(kept(home).map(({ id, text, kind }) => ({ id, text, kind }))).toEqual(kept(before).map(({ id, text, kind }) => ({ id, text, kind })))
      expect((home as { notesGone?: { replies?: string[] } }).notesGone?.replies ?? []).toEqual([])
    })

    /** The kept card as a merge left it before: the other's first post as an unread update among the replies. */
    const mergedBefore = (t: OrgThread, without: (r: ThreadReply) => boolean = () => false): OrgThread => {
      const old = (r: ThreadReply): ThreadReply => { if (r.text !== MORE) return r; const { ask: _a, askId: _i, options: _o, choices: _c, acted: _d, ...rest } = r; return { ...rest, kind: 'update', from: 'summary' } as ThreadReply }
      const on = <X extends { replies?: unknown }>(x: X): X => (x.replies ? { ...x, replies: (x.replies as ThreadReply[]).filter((r) => !without(r)).map(old) } : x)
      return { ...t, ...(t.opener ? { opener: on(t.opener as never) } : {}), messages: t.messages.map((m) => on(m as never)) } as OrgThread
    }

    it('one merged before the rule reads so by the rule alone: its first post is the decision\'s message', async () => {
      const { into, fresh } = await pair('his request, asking')
      await store.mergeThread(N, fresh, into, BY, { sameDecision: true } as never)
      const t = mergedBefore(await card(into))
      expect(kept(t).find((r) => r.text === MORE)).toMatchObject({ kind: 'update', was: { thread: fresh } })
      const s = s5(asHeld(t))
      expect(Object.values(s.messages)).not.toContain('read')
      expect(s.messages[kept(t).find((r) => r.text === MORE)!.id!]).toBe('decide')
      expect(Object.values(s.boxes)).not.toContain('read')
    })

    it('a merged first post that asked nothing stays an update of its own, his to read', async () => {
      const into = (await store.openNodeThread(N, { from: 'node', title: 'Paths', text: 'The gravel is on the path.', state: 'answered', reply: 'The gravel is on the path.' } as never, BY)).id
      const from = (await store.openNodeThread(N, { from: 'node', title: 'Beds', text: 'The south bed is dug.', state: 'answered', reply: 'The south bed is dug.' } as never, BY)).id
      await store.mergeThread(N, from, into, BY, {} as never)
      const t = await card(into)
      const its = kept(t).find((r) => (r as { was?: { thread: string } }).was?.thread === from)!
      expect(its.text).toBe('The south bed is dug.')
      expect(s5(t).messages[its.id!]).toBe('read')
    })

    it('one stored before the rule is brought as the question too', async () => {
      const { into, fresh } = await pair('his request, asking')
      await store.writeThreadsFor(N, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id !== fresh ? t : { ...t, opener: { ...t.opener!, replies: [{ name: 'A1', at: postOf(t).at, filedAt: postOf(t).at, kind: 'update', text: postOf(t).text, from: 'opener' }] } as never })) }, out: undefined, changed: { kind: 'updated', threadId: fresh } }))
      await store.mergeThread(N, fresh, into, BY, { sameDecision: true } as never)
      const t = await card(into)
      expect(kept(t).filter((r) => r.text === MORE)).toHaveLength(1)
      expect(Object.values(s5(asHeld(t)).messages)).not.toContain('read')
      await splitBack(N, into, fresh, 'human')
      expect(kept(await card(into)).some((r) => r.text === MORE)).toBe(false)
      expect(postOf(await card(fresh)).text).toBe(MORE)
    })
  })
})

describe('the ways a card opens', () => {
  const SRC = path.resolve(import.meta.dirname, '../../../src')
  const code = (fs.readdirSync(SRC, { recursive: true }) as string[]).map((f) => f.split(path.sep).join('/')).filter((f) => f.endsWith('.ts'))
    .map((f) => [f, fs.readFileSync(path.join(SRC, f), 'utf-8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))] as const)
  /** A first post made in the source, or a card opened by the store's own openers. */
  const OPENS = /\bopener: \{(?: text\b|$)|(?<!function )\b(?:openThread|openNodeThread|openLetterThread|openChoiceThread|openAskThreadIn)\(/
  const node = Object.keys(WAYS).filter((w) => w.startsWith('a card'))
  const KNOWN: Record<string, { lines: number; ways: string[] } | { lines: number; asksNothing: string }> = {
    'core/org/threads-model.ts': { lines: 1, ways: node },
    'core/org/threads-store.ts': { lines: 5, ways: [...node, 'the task\'s own question'] },
    'core/org/reply-card-decision.ts': { lines: 1, ways: node },
    'web/routes/org-threads-v1.ts': { lines: 1, ways: node },
    'core/human-inbox/letter-to-thread.ts': { lines: 1, ways: node },
    'core/org/letter-thread-model.ts': { lines: 1, ways: ['a decision letter'] },
    'core/human-inbox/letter-threads.ts': { lines: 1, ways: ['a decision letter'] },
    'core/org/choice-thread-model.ts': { lines: 1, ways: ['a Board choice'] },
    'core/boards/choice-threads.ts': { lines: 1, ways: ['a Board choice'] },
    'core/human-inbox/sign-in-card.ts': { lines: 1, ways: ['the sign-in card'] },
    'core/topics/topic-host.ts': { lines: 1, asksNothing: 'the card a topic keeps its talk on' },
    'core/org/thread-explicit-open.ts': { lines: 1, asksNothing: 'a matter of his chat, opened working' },
    'core/org/thread-layers.ts': { lines: 1, asksNothing: 'a card that only groups others' },
    'core/org/line-threads.ts': { lines: 1, asksNothing: 'a status line drawn as a card, never stored: it holds no message' },
    'replica/threads-overlay.ts': { lines: 1, asksNothing: 'a write held on a host drawn over its read-only copy, never stored: the leader opens the card when it is back' },
  }

  it('each is known, with a case above when it can ask him', () => {
    const found = Object.fromEntries(code.map(([f, lines]) => [f, lines.filter((l) => OPENS.test(l)).length] as const).filter(([, n]) => n).sort())
    expect(found, 'a new way to open a card: add its case to WAYS, or say why it asks nothing').toEqual(Object.fromEntries(Object.entries(KNOWN).map(([f, k]) => [f, k.lines] as const).sort()))
    for (const k of Object.values(KNOWN)) if ('ways' in k) for (const w of k.ways) expect(WAYS, w).toHaveProperty([w])
  })
})
