/**
 * An answered decision is one line that says the question and the answer, with the page drawn anew, and a press shows it
 * whole, the answer under its greyed options, because the reply already repeats the question. This holds whoever asked it, for an
 * answer in free words or an option with words. While nobody has replied, the answer stands by itself after that line and says so:
 * the whole question with grey options is not drawn there, since nothing in it waits. The store's own writes make the threads,
 * real React draws the cards, and a few made at random are counted: each answer is drawn once. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k] }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { fileMessage } = await import('../../src/core/org/threads-model')
const { withRequests } = await import('../../src/core/org/thread-requests-write')
const { answersIn, isLastSaid } = await import('../../web/src/components/org/decision-answer')
const { answeredLine, askedLine, isAnswered } = await import('../../web/src/components/org/answered-line')
const { noteCleared } = await import('../../web/src/components/org/ack-stay-release')
const { boxesIn, itemsOfThread } = await import('../../web/src/components/org/thread-time-model')
const { requestSwitches } = await import('../helpers/request-page')
const { seeded } = await import('../helpers/made-up-threads')

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const WORDS = 'The van is free on two days.', ASK = 'Which day does the van come?', DAYS = ['On Monday', 'On Friday']
const OWN = 'neither, ask the driver for Thursday', WITH = 'before the shop opens', NEWS = 'It is arranged, and the gate stays open.'
const ON = ['threads_ack_stays', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack', 'threads_ack_every_card']

type Loose = any // eslint-disable-line @typescript-eslint/no-explicit-any -- the store's rows as a test writes them
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as Loose).Element
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
beforeEach(() => {
  requestSwitches(true)
  for (const k of ON) flags[k] = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  requestSwitches(false)
  for (const k of Object.keys(flags)) delete flags[k]
})

let made = 0
/** One thread as the store writes it: `post`, the agent opened it with the question; else he asked something first. */
class Thread {
  file: Loose
  marks: Loose = { req: 1, thread: 1 }
  asks = 0
  id = `th-0c1b2c3d${String(++made).padStart(4, '0')}`
  constructor(public post: boolean) {
    this.file = { version: 1, taskId: 'garden', threads: [] }
    const own = { id: this.id, title: 'Plant order', titled: true, createdAt: at(60), updatedAt: at(60) }
    if (!post) this.put({ ...own, state: 'new', by: 'human', messages: [{ id: 'tm-0c1b2c3d0001', at: at(60), text: 'What about the plant order?', via: 'chat' }] }, 60)
    else this.put({ ...own, ...this.question(50, ASK, WORDS), by: 'agent', createdAt: at(50), messages: [], opener: { text: WORDS, at: at(50), from: 'node', by: 'agent' } }, 50)
    if (!post) this.ask(50)
  }
  get t(): Loose { return this.file.threads[0] }
  put(t: Loose, min: number): void { const r = withRequests(this.file, { ...this.file, threads: [t] }, { node: 'garden', marks: this.marks, at: at(min) } as never) as Loose; this.file = r.file; this.marks = r.marks }
  question(min: number, ask: string, reply: string): Loose { return { state: 'needs', needsAt: at(min), ask, askId: `ask-0c1b2c3d${++this.asks}`, options: DAYS.map((label, i) => ({ id: `o${i + 1}`, label })), reply, replyAt: at(min), reply_by: 'agent', updatedAt: at(min) } }
  ask(min: number, ask = ASK, reply = WORDS): this { this.put({ ...this.t, ...this.question(min, ask, reply) }, min); return this }
  /** He answers the question it asks him, as his press on its card sends it. */
  answers(text: string, min: number): this {
    const next = fileMessage(this.file, { text, via: 'follow-up', at: at(min), threadId: this.id, answers: { ask_id: this.t.askId }, ...(DAYS.includes(text.split('\n')[0]!) ? { chose: true } : {}) } as never) as Loose
    this.put(next.file.threads[0], min)
    return this
  }
  /** He writes something of his own on the card. */
  says(text: string, min: number, how: Loose = {}): this {
    const next = fileMessage(this.file, { text, via: 'follow-up', at: at(min), threadId: this.id, ...how } as never) as Loose
    this.put(next.file.threads[0], min)
    return this
  }
  /** The agent's own answer to the last thing he wrote. */
  replies(text: string, min: number): this {
    const last = this.t.messages.at(-1)
    this.put({ ...this.t, state: 'answered', updatedAt: at(min), messages: this.t.messages.map((m: Loose) => (m === last ? { ...m, answer: { text, at: at(min) } } : m)) }, min)
    return this
  }
  /** He read all of it. */
  read(min: number): this {
    const done = (h: Loose) => (h?.replies ? { ...h, replies: h.replies.map((r: Loose) => (r.acted ? r : { ...r, acted: { at: at(min), how: 'ack' } })) } : h)
    this.file = { ...this.file, threads: [{ ...this.t, ...(this.t.opener ? { opener: done(this.t.opener) } : {}), messages: this.t.messages.map((m: Loose) => ({ ...done(m), readAt: at(min) })) }] }
    return this
  }
  /** As a release before his answer was kept on the question left it: read by the old rules. */
  old(): this {
    const was = (h: Loose) => (h?.replies ? { ...h, replies: h.replies.map((r: Loose) => (r.kind === 'ask' && r.acted ? { ...r, acted: { at: r.acted.at, how: 'legacy' } } : r)) } : h)
    this.file = { ...this.file, threads: [{ ...this.t, ...(this.t.opener ? { opener: was(this.t.opener) } : {}), messages: this.t.messages.map((m: Loose) => { const { onQuestion: _on, ...rest } = was(m); return rest }) }] }
    return this
  }
  get page(): Loose { return { ...this.t, status5: status5Of(this.t as never, NOW) } }
}

async function draw(x: Thread, page: Loose = x.page, key = ''): Promise<void> {
  const t = page as never
  const card = createElement(ThreadItem, { key, t, all: [t], shared: new Set(), tasks: [], state: { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never, onFollowUp: () => {}, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false } as never)
  await act(async () => { root!.render(createElement(MemoryRouter, null, card)) })
}
const count = (words: string, of: Element = host) => (of.textContent ?? '').split(words).length - 1
const entries = (words: string) => Array.from(host.querySelectorAll('[data-testid="org-thread-entry"]')).filter((el) => count(words, el) > 0)
/** One box has the question `ask`, its options greyed, and his answer `said` under them, which stands nowhere else. */
function together(ask: string, said: string): Element {
  expect(count(said), host.textContent!).toBe(1)
  expect(entries(ask).length, host.textContent!).toBe(1)
  const box = entries(ask)[0]!, text = box.textContent!
  expect(count(said, box), text).toBe(1)
  const options = Array.from(box.querySelectorAll('[data-testid="org-thread-decided-options"]'), (el) => el.textContent!), from = text.indexOf(ask)
  expect(options.length, text).toBeGreaterThan(0)
  for (const o of options) expect(DAYS.every((d) => o.includes(d)), o).toBe(true)
  // His words come after the options of this question, and before anything the next one says.
  expect(text.slice(from, text.indexOf(said)).split(DAYS[1]!).length - 1, text).toBe(1)
  // Nothing on the card is an empty strip where his answer was filed.
  expect(Array.from(host.querySelectorAll('[data-testid="org-request-asked"]')).filter((el) => !el.textContent!.trim()).length, text).toBe(0)
  return box
}
/** The question `ask` is a line that ends in `end`, no option of it in sight, and his answer `said` stands after it, once, in no line, and says nobody replied. */
function waitsAlone(ask: string, end: string, said: string): void {
  expect(answered().filter(([q]) => q === ask), host.textContent!).toEqual([[ask, end]])
  expect(host.querySelectorAll('[data-testid="org-thread-decided-options"]').length, host.textContent!).toBe(0)
  expect([count(said), count('No reply yet')], host.textContent!).toEqual([1, 1])
  const his = Array.from(host.querySelectorAll('.org-request-said')).find((el) => count(said, el) > 0)!
  expect([count('No reply yet', his), !!his.closest('[data-testid="org-request-fold"]')], host.textContent!).toEqual([1, false])
  expect(host.textContent!.indexOf(said), host.textContent!).toBeGreaterThan(host.textContent!.indexOf(ask))
}
const items = (x: Thread) => itemsOfThread(x.page, new Set(), NOW, { decision: (t: Loose) => ({ stored: t, decides: false }), everyAck: true, once: true, status: true } as never)

describe.each([['the agent opened the thread with', true], ['asked under words of his', false]])('a decision %s', (_name, post) => {
  describe.each([['in his own words', OWN, OWN, undefined], ['with an option and words', `${DAYS[0]}\n\n${WITH}`, WITH, DAYS[0]]])('answered %s', (_how, sent, said, pick) => {
    it.each([['now', false], ['by an older release', true]])('is one line while the agent has not replied, his answer after it by itself, stored %s', async (_when, old) => {
      const x = new Thread(post).answers(sent, 30)
      await draw(old ? x.old() : x)
      // An older release kept no pick: his whole message says it.
      waitsAlone(ASK, pick && !old ? `Chose ${pick}` : 'Replied', said)
      await openLines()
      expect([count(said), count('No reply yet'), host.querySelectorAll('[data-testid="org-thread-decided-options"]').length], host.textContent!).toEqual([1, 1, 1])
    })

    it('is one line over his answer and the reply he has not read, which stand whole; pressed, the question is whole again over them', async () => {
      await draw(new Thread(post).answers(sent, 30).replies(NEWS, 20))
      expect(answered(), host.textContent!).toEqual([[ASK, pick ? `Chose ${pick}` : 'Replied']])
      // The reply says what it answers: his words right over it, until he read it.
      expect([entries(WORDS).length, count(said), count(NEWS), count('No reply yet')], host.textContent!).toEqual([0, 1, 1, 0])
      expect(host.textContent!.indexOf(NEWS), host.textContent!).toBeGreaterThan(host.textContent!.indexOf(said))
      expect(host.querySelectorAll('[data-testid="org-thread-decided-options"]').length).toBe(0)
      await openLines()
      const text = together(ASK, said).textContent!
      expect(count(NEWS), text).toBe(1)
      expect(text.indexOf(NEWS), text).toBeGreaterThan(text.indexOf(said))
      expect(count('No reply yet'), host.textContent!).toBe(0)
    })

    it('is one line once he read all of it, and one press shows the question, its options and his answer', async () => {
      await draw(new Thread(post).answers(sent, 30).replies(NEWS, 20).read(10))
      expect(count(said), host.textContent!).toBe(0)
      const lines = host.querySelectorAll('[data-testid="org-thread-box-line"]')
      expect(lines.length, host.textContent!).toBe(1)
      expect(entries('Replied')[0]?.textContent, host.textContent!).toContain(pick ? `Chose ${pick}` : 'Replied')
      await act(async () => { (lines[0] as HTMLElement).dispatchEvent(new (window as Loose).Event('click', { bubbles: true })) })
      together(ASK, said)
      expect(count(NEWS), host.textContent!).toBe(1)
    })

    it('is one item of the Time view with his answer and the reply', () => {
      for (const x of [new Thread(post).answers(sent, 30), new Thread(post).answers(sent, 30).replies(NEWS, 20)]) {
        const has = items(x).filter((c) => boxesIn(c).some((b) => b.messages.some((m) => m.text === sent) || [b, ...(b.more ?? [])].some((r) => r.text?.includes(WORDS))))
        expect(has.length).toBe(1)
        expect(has[0]!.read).toBe(false)
      }
    })
  })

  it('keeps his answer when the agent asks the next one: each stands in its own question', async () => {
    const x = new Thread(post).answers(OWN, 30).ask(20, 'Who opens the gate?', 'The gate is locked on Thursdays.')
    await draw(x)
    // The next question is the agent's word on his answer: nothing says it waits (2026-12-27, three real cards).
    expect(count('No reply yet'), host.textContent!).toBe(0)
    await openLines()
    together(ASK, OWN)
    x.answers('the porter has the key', 15).replies(NEWS, 10)
    await draw(x)
    expect(count(OWN), host.textContent!).toBe(1)
    together('Who opens the gate?', 'the porter has the key')
  })
})

const LINES = '[data-testid="org-thread-box-line"], [data-testid="org-request-read"]'
/** The lines of the decisions he answered, each by itself: the question, and what stands at its end. */
const answered = () => Array.from(host.querySelectorAll('[data-testid="org-request-read"].is-answered'), (el) => [el.querySelector('.wn-disclosure-label')!.textContent, el.querySelector('.org-request-state')!.textContent])
/** What he answered, as the lines of what he is done with say it at their end. */
const ends = () => Array.from(host.querySelectorAll('[data-testid="org-request-read"] .org-request-state'), (el) => el.textContent)
/** Every line of the card opened, each pressed once. */
async function openLines(): Promise<void> {
  const pressed = new Set<Element>()
  for (let k = 0; k < 20; k++) {
    const line = Array.from(host.querySelectorAll(LINES)).find((el) => !pressed.has(el) && el.getAttribute('aria-expanded') !== 'true')
    if (!line) return
    pressed.add(line)
    await act(async () => { line.dispatchEvent(new (window as Loose).Event('click', { bubbles: true })) })
  }
}

// An unread reply must not open the decisions already answered in its Request: only the answer still waiting for a reply stands open.
describe('several answered decisions fold into one line with none of the answer words, and only the answer still waiting for a reply stands beside it', () => {
  const LAST = 'the third is for the shop'
  const three = () => {
    const x = new Thread(false).answers('mine to the first', 48).replies('Noted the first.', 46).ask(44, 'Who opens the gate?', 'The gate is locked.')
      .answers('mine to the second', 42).replies('Noted the second.', 40).read(39)
    return x.ask(38, 'Who waters it?', 'It is dry.').answers(LAST, 36)
  }
  /** How many of the answers each folded line says: none, to keep the line short; the answer words are in it once it is open. */
  const ends = () => Array.from(host.querySelectorAll('[data-testid="org-request-read"][aria-expanded="false"]'), (el) => [LAST, 'mine to the first', 'mine to the second'].filter((w) => el.textContent!.includes(w)).length), BOTH = [0]
  /** What is drawn whole, its options in sight. */
  const wholes = () => Array.from(host.querySelectorAll('[data-testid="org-request-answered"] .org-thread-q, [data-testid="org-request-answered"] .session-msg-user'), (el) => el.textContent!.trim()).filter((x, i, a) => a.indexOf(x) === i)
  it('the agent has not replied to the newest', async () => {
    await draw(three())
    expect(count(LAST), host.textContent!).toBe(1)
    expect(count('No reply yet'), host.textContent!).toBe(1)
    expect(ends(), host.textContent!).toEqual(BOTH)
  })
  it('its reply is unread: one line for the three, his last answer and that reply whole, and it opens each', async () => {
    await draw(three().replies(NEWS, 30))
    expect(ends(), host.textContent!).toEqual([0])
    expect([count(LAST), count(NEWS), wholes()], host.textContent!).toEqual([1, 1, []])
    await act(async () => { host.querySelector('[data-testid="org-request-read"]')!.dispatchEvent(new (window as Loose).Event('click', { bubbles: true })) })
    expect([wholes(), count(LAST)]).toEqual([['mine to the first', 'mine to the second'], 1])
  })
  it('what comes while he looks folds nothing: the line is there when the card is drawn anew', async () => {
    const x = three()
    await draw(x)
    x.replies(NEWS, 30)
    await draw(x)
    expect([wholes(), count(LAST), count(NEWS), ends().length], host.textContent!).toEqual([[], 1, 1, 1])
    // The reply takes the card to another group of the list: drawn as another card in the same moment, it is as it was.
    await draw(x, x.page, 'another group')
    expect([wholes(), count(LAST), count(NEWS), ends().length], host.textContent!).toEqual([[], 1, 1, 1])
    noteCleared([x.id], [], [])
    await draw(x)
    expect([wholes(), count(LAST), count(NEWS), ends().length], 'his Hide all, the reply unread: ' + host.textContent!).toEqual([[], 1, 1, 1])
    x.read(20)
    noteCleared([x.id], [], [])
    await draw(x)
    expect(count(LAST), 'the reply read: ' + host.textContent!).toBe(0)
  })
  // Which answer a reply is for is what the store kept, never only when it came.
  const FIRST = 'mine to the first', SECOND = 'mine to the second'
  const on = (x: Thread, words: string, text: string, min: number): Thread => {
    x.put({ ...x.t, state: 'answered', updatedAt: at(min), messages: x.t.messages.map((m: Loose) => (m.text === words ? { ...m, answer: { text, at: at(min) } } : m)) }, min)
    return x
  }
  const two = () => new Thread(false).answers(FIRST, 40).ask(38, 'Who opens the gate?', 'The gate is locked.').answers(SECOND, 36)
  it('a late reply to the older one, unread: both are in a line, that reply whole', async () => {
    await draw(on(two(), FIRST, NEWS, 30))
    expect([ends(), count(NEWS), wholes()], host.textContent!).toEqual([BOTH, 1, []])
  })
  it('a reply to each, both unread: both are in a line, both replies whole', async () => {
    await draw(on(on(two(), SECOND, 'Noted the second.', 32), FIRST, NEWS, 30))
    expect([ends(), count('Noted the second.'), count(NEWS)], host.textContent!).toEqual([BOTH, 1, 1])
  })
  it('what is being written is the reply to the last thing he said; a short word of his after it is no writing again', () => {
    const m = (min: number, more: Loose = {}) => ({ id: `tm-${min}`, at: at(min), text: 'words', via: 'chat', ...more }) as never
    expect(isLastSaid([m(40)], [m(60), m(40)])).toBe(true)
    expect(isLastSaid([m(40)], [m(40), m(39, { reactsTo: { req: 1 } })])).toBe(true)
    expect(isLastSaid([m(40)], [m(40), m(30)])).toBe(false)
    expect(isLastSaid([], [m(40)])).toBe(false)
  })
  it('two questions up at once, neither answer replied to: what the server says waits stands', async () => {
    const x = two(), owed: string[] = x.page.status5.unanswered ?? []
    await draw(x)
    for (const [w, id] of x.t.messages.filter((m: Loose) => [FIRST, SECOND].includes(m.text)).map((m: Loose) => [m.text, m.id])) if (owed.includes(id)) expect(count(w), host.textContent!).toBe(1)
    expect(owed.length).toBeGreaterThan(0)
  })
  it('an unread reply beside a question he has not answered: his are in a line, that question stands', async () => {
    const x = new Thread(false).answers('mine to the first', 48).replies('Noted the first.', 46).read(45).ask(44, 'Who opens the gate?', 'The gate is locked.')
      .answers('mine to the second', 42).replies('Noted the second.', 40).ask(38, 'Who waters it?', 'It is dry.')
    await draw(x)
    expect([ends(), wholes()], host.textContent!).toEqual([BOTH, []])
    expect([count('Noted the second.'), count('It is dry.')], host.textContent!).toEqual([1, 1])
  })
})

it('a few made at random: each of his answers is on the card once, in one box with its question', async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const r = seeded(seed), x = new Thread(r() < 0.5)
    const said: Array<[string, string]> = []
    let min = 50, ask = ASK
    for (let i = 0, n = 1 + Math.floor(r() * 3); i < n; i++) {
      const own = `answer ${seed} of ${i} in his words`
      x.answers(r() < 0.3 ? `${DAYS[i % 2]}\n\n${own}` : own, min -= 3)
      said.push([ask, own])
      if (r() < 0.6) x.replies(`reply ${seed} to ${i} is here`, min -= 3)
      if (i + 1 < n) x.ask(min -= 3, ask = `Question ${seed} number ${i + 1}?`, `Background ${seed} number ${i + 1}.`)
    }
    expect([...answersIn(x.t).values()].flat().length, `${seed}`).toBe(said.length)
    await draw(x)
    // What he is done with stands on lines: each opens where it is.
    await openLines()
    for (const [q, own] of said) {
      expect(count(own), `${seed}: ${own}: ${host.textContent}`).toBe(1)
      expect(entries(own).some((el) => count(q, el) > 0), `${seed}: ${own} with ${q}: ${host.textContent}`).toBe(true)
    }
    await act(async () => { root!.unmount() })
    root = createRoot(host)
  }
})

// While he waits the card says so in sight, whatever folds (2026-12-26, a review: each of the three lost it).
describe('he waits, and it is said in sight', () => {
  const SECOND = 'Who opens the gate?', PORTER = 'the porter does it'
  const waits = () => expect(count('No reply yet'), host.textContent!).toBe(1)
  it('two decisions answered one after the other, the agent said nothing on the newest: both are in one line, and his answer to the newest stands after it and says he waits', async () => {
    await draw(new Thread(true).answers(OWN, 40).ask(30, SECOND, 'The gate is locked at six.').answers(PORTER, 20))
    waits()
    expect([count(ASK), count(SECOND), count(OWN), count(PORTER)], host.textContent!).toEqual([0, 0, 0, 1])
    expect(host.querySelector('[data-request] [data-testid="org-request-state"]')?.textContent, 'said beside his words, not again by the name').toBe('')
    // Opened, each question is there, the older with his answer in it, which waits for nothing.
    await openLines()
    expect([count(ASK), count(SECOND), count(OWN), count(PORTER)], host.textContent!).toEqual([1, 1, 1, 1])
    waits()
  })
  it.each([['the agent opened the thread with', true], ['asked under words of his', false]])('his Hide all folds no decision he waits on: one %s', async (_name, post) => {
    const x = new Thread(post).answers(OWN, 30)
    await draw(x)
    noteCleared([x.id], [], [])
    await draw(x)
    waits()
    expect(count(OWN), host.textContent!).toBe(1)
  })
  it('something he wrote, then an option with no words', async () => {
    await draw(new Thread(false).says('also, water the figs', 32).answers(DAYS[0]!, 30))
    waits()
  })
})

it.each([
  ['a pick', { text: DAYS[0], pick: DAYS[0] }, 'Chose On Monday'],
  ['a pick with words', { text: `${DAYS[0]}\n\n${WITH}`, pick: DAYS[0] }, `Chose On Monday: ${WITH}`],
  ['words of his own', { text: OWN }, `Replied: ${OWN}`],
  ['words over many lines', { text: 'neither\n\n- ask **the driver**' }, 'Replied: neither. ask the driver'],
  ['pictures alone', { text: '', images: ['a', 'b'] }, 'Replied: 2 pictures'],
  ['a pick with a picture', { text: DAYS[0], pick: DAYS[0], images: ['a'] }, 'Chose On Monday: 1 picture'],
  ['a pick kept with no message of his', { pick: DAYS[0] }, 'Chose On Monday'],
  ['an answer that did not reach the agent', { text: OWN, lost: 'Your answer did not arrive' }, 'Your answer did not arrive'],
] as Array<[string, Loose, string]>)('what the line says he answered: %s', (_how, { text, images, pick, lost }, says) => {
  const x = { p: { text: WORDS, ...(text === undefined ? {} : { answered: [{ id: 'tm-1', at: at(1), text, via: 'chat', ...(images ? { images } : {}) }] }), ...(pick ? { chose: { options: [], pick } } : {}) }, each: { ended: { how: 'replied', ...(pick ? { pick } : {}), ...(lost ? { lost } : {}) } } } as never
  expect(answeredLine({ title: 'Plant order', messages: [] } as never, x)).toBe(says)
  expect([isAnswered(x), askedLine(x)]).toEqual([true, WORDS])
})
