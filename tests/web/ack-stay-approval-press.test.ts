/**
 * His Approve on an approval drawn on a list's card (web/src/components/approvals/ThreadApprovals.tsx).
 * Two stores hear his press: the approvals store marks his answer on its way (`busy`) in the commit of
 * his press; the list's store of greyed cards (ack-stay-store.tsx, the source of the card's
 * data-ack-stay) tells it a commit later. 2026-12-17: in the commit between, the approval box took its
 * picture "as at his press" from the state with his answer on its way, whose keys draw no "Approve, and
 * stop asking me" line, so for the whole stay the box and the card stood 26 px shorter
 * (thread-list-every-press-stays.spec.ts :426, "height": 26, "next": 26).
 *
 * Through the real list hook (useAckStay, a list that holds every press) and the real approvals store
 * (its API mocked, the answer held on its way), his press is a click on the box's Approve. Every commit:
 * the card's stay label exactly when the card has data-ack-stay, the approval's own label exactly when
 * its box is greyed, and the box drawn as before his press (its "stop asking me" line, its keys not
 * busy) till the stay draws it. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { Profiler, createElement as h, act, memo } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const FLAGS: Record<string, boolean> = { threads_ack_stays: true }
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => FLAGS, useExperimental: (id: string) => !!FLAGS[id], experimentalOn: () => false }))
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: (t: string) => `<p>${String(t ?? '')}</p>`, renderMarkdown: (t: string) => `<p>${String(t ?? '')}</p>` }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {}, showApprovalNotice: () => {} }))
vi.mock('../../web/src/api/test-run', () => ({ testRunLabel: () => null }))

const T0 = Date.parse('2026-12-17T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const WAX = 'ap-graftwax0001'
const TIES = 'ap-treeties0001'
const approval = (id: string) => ({
  id, what: id === WAX ? 'Order the grafting wax' : 'Order the tree ties', digest: `dg-${id}`, mode: 'tap', status: 'pending',
  requester: { host: '__local__', taskId: 'task-orchard01', taskTitle: 'Orchard work' }, context: { why: 'The pear tree is grafted on Friday.' },
  createdAt: iso(-1), expiresAt: iso(60),
})
/** The server's list, and his answer held on its way till a case lets it go. */
const api = vi.hoisted(() => ({ listed: [] as unknown[], answers: [] as Array<{ id: string; go: () => void }> }))
vi.mock('../../web/src/api/approvals', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listApprovals: async () => ({ approvals: api.listed, askMe: true }),
  answerApproval: (id: string, body: { decision: 'approve' | 'deny' }) => new Promise((resolve) => {
    const a = (api.listed as Array<{ id: string }>).find((x) => x.id === id)!
    api.answers.push({ id, go: () => resolve({ approval: { ...a, status: body.decision === 'approve' ? 'approved' : 'denied', answer: { decision: body.decision, at: iso(0), mode: 'tap', device: { name: 'Web console', kind: 'web' } } } }) })
  }),
}))

const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { useAckStayAttrs } = await import('../../web/src/components/org/ack-stay-store')
const { CardStayLabel } = await import('../../web/src/components/org/stay-label')
const { ThreadApprovals } = await import('../../web/src/components/approvals/ThreadApprovals')
const { refreshApprovals, resetApprovalsForTest } = await import('../../web/src/components/approvals/approvals-store')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread

/** A Working card the approvals of its task show on: nothing else on it waits on him. */
const PEAR = { id: 'th-pear0000001', title: 'pear grafting', state: 'working', tasks: ['task-orchard01'], createdAt: iso(-60), updatedAt: iso(-5), messages: [] } as unknown as Thread

interface Drawn { attr: boolean; label: boolean; held: boolean; boxAttr: boolean; boxLabel: boolean; stop: boolean; busy: boolean }

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.getComputedStyle = () => ({ getPropertyValue: () => '' })
})

describe('his Approve on a list\'s card: the label, the grey and the approval box change in one commit, the box as before his press', () => {
  let root: { render: (n: unknown) => void; unmount: () => void } | null = null
  let host: HTMLElement
  const commits: Drawn[] = []

  /** WAX's box and the card around it, read from the DOM in one commit. */
  const read = (): Drawn => {
    const li = host.querySelector('[data-testid="garden-card"]')!
    const box = li.querySelector(`[data-testid="thread-approval"][data-approval-id="${WAX}"]`)
    const cardLabel = [...li.querySelectorAll('[data-testid="thread-ack-stay-label"]')].some((l) => !l.closest('[data-testid="thread-approval"]'))
    return {
      attr: li.hasAttribute('data-ack-stay'), label: cardLabel, held: !!box?.hasAttribute('data-approval-held'),
      boxAttr: !!box?.hasAttribute('data-ack-stay-box'), boxLabel: !!box?.querySelector('[data-testid="thread-ack-stay-label"]'),
      stop: !!box?.querySelector('[data-testid="approval-stop-asking"]'), busy: !!box?.querySelector('[aria-busy]'),
    }
  }
  /** The card as a list draws it (memo: the list's own draws never reach it). */
  const Card = memo(function Card({ state }: { state: State }) {
    return h('li', { 'data-testid': 'garden-card', className: 'org-thread', ...useAckStayAttrs(PEAR.id) },
      h(CardStayLabel, { threadId: PEAR.id }), h(ThreadApprovals, { t: PEAR, all: [PEAR], tasks: [], state }))
  })
  function Harness({ given }: { given: State }) {
    const list = useAckStay(given, 'node-orchard', { every: true })
    return list.provide(h(Profiler, { id: 'card', onRender: () => { commits.push(read()) } }, h(MemoryRouter, null, h(Card, { state: list.state })))) as never
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: T0, toFake: ['Date'] })
    resetApprovalsForTest()
    api.answers.length = 0
    host = document.createElement('div') as unknown as HTMLElement
    document.body.appendChild(host as never)
    root = createRoot(host)
    commits.length = 0
  })
  afterEach(async () => {
    await act(async () => { root!.unmount() })
    vi.useRealTimers()
  })

  async function pressApprove(listed: string[]): Promise<Drawn[]> {
    api.listed = listed.map(approval)
    const given = { threads: [PEAR], error: null, update: vi.fn(async () => true), split: async () => true, heard: vi.fn() } as unknown as State
    await act(async () => { await refreshApprovals() })
    await act(async () => { root!.render(h(Harness, { given })) })
    const before = read()
    expect(before, 'drawn live before his press, with its "stop asking me" line').toMatchObject({ attr: false, held: false, stop: true, busy: false })
    commits.length = 0
    const key = host.querySelector(`[data-approval-id="${WAX}"] [data-testid="approval-approve"]`) as unknown as { click: () => void }
    await act(async () => { key.click() })
    expect(api.answers.map((a) => a.id), 'his answer went').toEqual([WAX])
    const pressed = [...commits]
    // The server files it: the stay keeps drawing the box as at his press.
    await act(async () => { api.answers[0]!.go() })
    return [...pressed, ...commits.slice(pressed.length)]
  }

  /** Every commit from his press on: the card's label with its data-ack-stay; the box as before his press while it is live, its picture once held. */
  function eachCommit(drawn: Drawn[]): void {
    for (const [i, c] of drawn.entries()) {
      expect(c.label, `commit ${i}: the card's stay label drawn ${c.label ? 'without' : 'beside'} its data-ack-stay`).toBe(c.attr)
      expect(c.boxLabel, `commit ${i}: the approval's own label drawn ${c.boxLabel ? 'without' : 'beside'} its box's grey`).toBe(c.boxAttr)
      expect(c.stop, `commit ${i}: the box lost its "stop asking me" line (drawn with his answer on its way: 26 px shorter)`).toBe(true)
      expect(c.busy, `commit ${i}: the box drawn with his answer on its way`).toBe(false)
    }
  }

  it('the last thing on the card his: the card greys whole and the box is drawn as before his press, every commit', async () => {
    const drawn = await pressApprove([WAX])
    expect(drawn.some((c) => c.attr && c.held), 'the card greyed whole, the box held').toBe(true)
    eachCommit(drawn)
    for (const [i, c] of drawn.entries()) expect(c.held, `commit ${i}: the box held without the card's grey`).toBe(c.attr)
  })

  it('another approval waiting: only that box greys, with its label, drawn as before his press, every commit', async () => {
    const drawn = await pressApprove([WAX, TIES])
    expect(drawn.some((c) => c.boxAttr && c.held), 'that approval greyed on its own').toBe(true)
    expect(drawn.some((c) => c.attr), 'the card stays his').toBe(false)
    eachCommit(drawn)
    for (const [i, c] of drawn.entries()) expect(c.held, `commit ${i}: the box held without its grey`).toBe(c.boxAttr)
  })
})
