/**
 * What a Threads card reads of its node's own task, held to one list (thread-item-same.ts OWNER_READS): the card draws
 * again for those fields and for no other. Each turn's end writes the node's task (its phase and that time, its read
 * mark, its old status word), and no card says any of them of the node; still all 42 cards of a list drew for that write,
 * twice each, for its two ways to the list (the node handed in, and its row of the task store) (2026-12-31).
 *
 *   the source   every use of the node's task in the cards' files is a read of a listed field, or hands it to a function
 *                below that reads listed fields alone: a card that starts to read another field fails here
 *   a turn ends  no card draws; the cards that do say a task's phase draw and say the new one
 *   any field    what a list kept over a write of every other field is what a page opened after it draws
 *
 * Invented garden data, on the pane of thread-pane-one-card-draws.test.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { beforeEach, describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { OWNER_READS } from '../../web/src/components/org/thread-item-same'
import { flags, api, NODE, at, OWNER, cardsDrawn, listDraws, rig, ALL_OPEN, Pane, atRest, mountPane, taskOf, byTestId, cardOf, fire, makeTaskRowsForTests } from './helpers/threads-pane-rig'

const ROOT = path.resolve(import.meta.dirname, '../..')
const CARDS = 'web/src/components/org'
const READS: ReadonlySet<string> = new Set(OWNER_READS)
/** The functions the cards hand the node's task to, with where each is written: their own reads are held to the list too. */
const HANDED: Record<string, string> = {
  backingNode: 'src/core/org/thread-at-work.ts', isOrgNode: 'src/core/org/org-tree.ts', resolveTaskSessionId: 'web/src/utils/session-status.ts',
  placeViewer: `${CARDS}/useThreadPlaces.ts`, useGroupsByState: `${CARDS}/thread-list-place.ts`, otherOwner: `${CARDS}/thread-card-answer.tsx`,
  useItemDetails: `${CARDS}/thread-light-item-details.tsx`, decisionOf: `${CARDS}/ThreadDecisionOnly.tsx`, factsOf: `${CARDS}/OneCardView.tsx`,
  askItemOf: `${CARDS}/answer-held.ts`, useAskItem: `${CARDS}/answer-held.ts`,
}
/** Where a card holding its task's own ask takes the task whole: it goes by the task's identity (thread-item-same.ts sameOwner). */
const HELD_ASK = new Set(['AskCard', 'useAskCardParts'])

const parse = (file: string, text = fs.readFileSync(path.join(ROOT, file), 'utf8')) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
const all = (root: ts.Node): ts.Node[] => { const out: ts.Node[] = []; const walk = (n: ts.Node) => { out.push(n); ts.forEachChild(n, walk) }; walk(root); return out }
const nameOf = (n: ts.Node | undefined): string => (!n ? '' : ts.isIdentifier(n) ? n.text : ts.isPropertyAccessExpression(n) ? n.name.text : '')

/** The files that hold the node's task as `owner`: a parameter, a prop or a field of that name typed Task. The brief is no card: it takes the node whole and has no such list. */
function cardFiles(): string[] {
  return fs.readdirSync(path.join(ROOT, CARDS)).filter((f) => /\.tsx?$/.test(f)).map((f) => `${CARDS}/${f}`)
    .filter((f) => f !== `${CARDS}/OrgBrief.tsx` && all(parse(f)).some((n) => (ts.isPropertySignature(n) || ts.isParameter(n)) && nameOf(n.name) === 'owner' && /\bTask\b|BoxReplyTo/.test(n.type?.getText() ?? '')))
}

/** Each use of the task that no rule above covers, as `file:line text`. `is`: the expression is the task. */
function strays(root: ts.Node, is: (n: ts.Node) => boolean, seen: string[]): string[] {
  const file = root.getSourceFile(), out: string[] = []
  for (const n of all(root)) {
    if (!is(n)) continue
    let use: ts.Node = n, up = n.parent
    while (ts.isNonNullExpression(up) || ts.isParenthesizedExpression(up) || ts.isAsExpression(up)) { use = up; up = up.parent }
    const bad = () => out.push(`${file.fileName}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${up.getText().replace(/\s+/g, ' ').slice(0, 90)}`)
    if (ts.isPropertyAccessExpression(up) && up.expression === use) {
      const field = up.name.text
      // Its status by its actions alone. A thread's `owner` names a task by its `task_id`: another thing, which no Task has.
      if (field === 'user_status' ? nameOf(up.parent) !== 'actions' : field !== 'task_id' && !READS.has(field)) bad()
      else seen.push(field)
      continue
    }
    // Asked whether there is one, listed among a hook's inputs, or handed on under its own name to a file read here.
    if (ts.isPrefixUnaryExpression(up) || ts.isArrayLiteralExpression(up) || ts.isShorthandPropertyAssignment(up)) continue
    if ((ts.isConditionalExpression(up) && up.condition === use) || (ts.isIfStatement(up) && up.expression === use)) continue
    if (ts.isBinaryExpression(up) && up.operatorToken.kind === ts.SyntaxKind.BarBarToken && ts.isConditionalExpression(up.parent) && up.parent.condition === up) continue
    if (ts.isBinaryExpression(up) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.EqualsEqualsEqualsToken].includes(up.operatorToken.kind) && (up.left === use || !ts.isJsxExpression(up.parent))) continue
    if (ts.isPropertyAssignment(up) && nameOf(up.name) === 'owner') continue
    if (ts.isJsxExpression(up) && ts.isJsxAttribute(up.parent)) {
      const to = up.parent.parent.parent as ts.JsxOpeningLikeElement
      if (nameOf(up.parent.name) === 'owner' || HELD_ASK.has(nameOf(to.tagName))) continue
    }
    if (ts.isPropertyAssignment(up) && nameOf(up.name) === 'task' && all(root).some((c) => ts.isCallExpression(c) && HELD_ASK.has(nameOf(c.expression)) && c.pos <= up.pos && c.end >= up.end)) continue
    if (ts.isCallExpression(up) && (up.arguments as readonly ts.Node[]).includes(use) && nameOf(up.expression) in HANDED) {
      const name = nameOf(up.expression)
      if (!seen.includes(name)) { seen.push(name); out.push(...inFunction(name, (up.arguments as readonly ts.Node[]).indexOf(use), seen)) }
      continue
    }
    bad()
  }
  return out
}
/** The same of a function the task is handed to, by its parameter in that place. */
function inFunction(name: string, place: number, seen: string[]): string[] {
  for (const n of all(parse(HANDED[name]!))) {
    const fn = ts.isFunctionDeclaration(n) && n.name?.text === name ? n : ts.isVariableDeclaration(n) && nameOf(n.name) === name && n.initializer && ts.isArrowFunction(n.initializer) ? n.initializer : null
    if (!fn?.body) continue
    const p = nameOf(fn.parameters[place]!.name)
    return strays(fn.body, (x) => ts.isIdentifier(x) && x.text === p && !(ts.isPropertyAccessExpression(x.parent) && x.parent.name === x) && !(ts.isPropertyAssignment(x.parent) && x.parent.name === x), seen)
  }
  return [`${name} is not in ${HANDED[name]}`]
}
/** The node's task in a card's file: `owner`, or the `owner` of what holds a card's parts; a thread's own `owner` (t.owner) is another thing. */
const isOwner = (n: ts.Node): boolean => (ts.isIdentifier(n) && n.text === 'owner' && ts.isExpression(n) && !ts.isBindingElement(n.parent) && !ts.isParameter(n.parent) && !ts.isPropertySignature(n.parent) && !ts.isJsxAttribute(n.parent)
  && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n))
  || (ts.isPropertyAccessExpression(n) && n.name.text === 'owner' && /^(a|b|to|field|given|next|prev|props)$/.test(nameOf(n.expression)))

describe('what a card reads of the node\'s task is one list', () => {
  it('every use of it in the cards\' files is of a listed field', () => {
    const seen: string[] = [], files = cardFiles().filter((f) => !/\/thread-(item|list)-same\.ts$/.test(f))
    expect(files).toEqual(expect.arrayContaining(['OrgThreads.tsx', 'thread-card-answer.tsx', 'thread-card-decision.tsx', 'ThreadTimeList.tsx', 'OneCardView.tsx'].map((f) => `${CARDS}/${f}`)))
    expect(files.flatMap((f) => strays(parse(f), isOwner, seen)), 'read by a card, and not in OWNER_READS').toEqual([])
    // Not green by finding nothing: the reads of the task the cards are known by.
    expect(seen.filter((x) => x === 'id').length).toBeGreaterThan(30)
    expect([...new Set(seen)]).toEqual(expect.arrayContaining(['title', 'org_role', 'user_status', 'session_id', 'backingNode', 'resolveTaskSessionId']))
  })

  it.each([
    ['a field', 'const x = owner?.phase'],
    ['a field of its status', 'const x = owner.user_status?.state'],
    ['a field taken apart', 'const { phase } = owner'],
    ['another name for it', 'const node = owner; const x = node.phase'],
    ['the whole of it, copied', 'const x = { ...owner }'],
    ['a function that is not listed', 'const x = userStateOf(owner!)'],
    ['a card part that takes it whole', 'const x = <TaskChip id="a" task={owner} />'],
  ])('a card that reads %s is found', (_what, code) => {
    expect(strays(parse('Made.tsx', code), isOwner, [])).toHaveLength(1)
  })
})

/** What a turn's end writes of the node's task, as the page hears it (recorded on made-up data, 2026-12-31), and the old status word a phase can carry. */
const TURN_ENDS = { phase: 'NEED_ACTION', phase_changed_at: at(0), unread: true, field_at: { phase: at(0), unread: at(0) }, status: 'done', updated_at: at(0), last_session_update: at(0) }
const IN_TURN = { ...OWNER, status: 'in_progress', phase: 'IN_PROGRESS', phase_changed_at: at(3), user_status: { state: 'waiting', at: at(30) } }
const row = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `Bed work ${id.slice(-4)}`, status: 'in_progress', phase: 'IN_PROGRESS', user_status: { state: 'waiting', at: at(30) }, ...over })
const rows = (node: Record<string, unknown>) => [node, ...(api.list as OrgThread[]).map((t) => row(taskOf(t.id)))] as never[]
/** The node's task written, by its two ways to the list: its row of the task store, and the node the page hands in. */
async function writeNode(over: Record<string, unknown>): Promise<void> {
  await act(async () => { rig.store!.latest = rig.store!.latest.map((t) => (t.id === NODE ? { ...t, ...over } as never : t)); for (const l of [...rig.store!.listeners]) l() })
  await atRest()
  rig.owner = { ...rig.owner, ...over }
  await act(async () => { rig.root!.render(createElement(Pane)) })
  await atRest()
}

for (const on of [false, true]) {
  describe(`a write of the node's task, ${on ? 'every experiment on' : 'every experiment off'}`, () => {
    beforeEach(() => {
      for (const f of EXPERIMENTAL_FEATURES) flags[f.id] = on
      rig.owner = IN_TURN
      // Every reply says the node wrote it, so every thread names the node's task.
      api.list = (api.list as OrgThread[]).map((t) => ({ ...t, reply_by: NODE }) as OrgThread)
    })
    /** Every group open. The node's own status stands (it decides which cards say Working: at-work-hooks.ts, a lookup of its own) unless a case takes it away. */
    const mount = async (cards: Record<string, Record<string, unknown>> = {}, node: Record<string, unknown> = {}) => {
      rig.foldMemory = ALL_OPEN
      api.list = (api.list as OrgThread[]).map((t) => ({ ...t, ...cards[t.id] }) as OrgThread)
      rig.owner = { ...IN_TURN, ...node }
      rig.store = makeTaskRowsForTests(rows(rig.owner), false, null)
      const first = await mountPane()
      expect(first.length, 'cards on the page').toBeGreaterThan(20)
      listDraws()
      return first
    }

    const unfold = async (id: string) => { const show = byTestId(cardOf(id), 'org-thread-show'); if (show) { await fire(show, 'click'); await atRest() } }

    it('a turn ends: no card draws, and not the list', async () => {
      await mount()
      await writeNode(TURN_ENDS)
      expect(listDraws(), 'the list').toBe(0)
      expect(cardsDrawn()).toEqual([])
      // Not green by never drawing: a field of the list draws them.
      await writeNode({ title: 'Kitchen garden' })
      expect(cardsDrawn().length, 'its title').toBeGreaterThan(20)
    })

    it('a card that says the node\'s phase draws as the turn ends, and says the new one', async () => {
      const [waits, due] = ['th-garden0006', 'th-garden0010']
      await mount({
        // Put aside by him, waiting on the node: the node's dot stands on it.
        [waits]: { state: 'pending', ackedAt: at(50), ackPlaced: { at: at(40), by: 'node', to: 'waiting' }, awaits: { tasks: [{ id: NODE, title: 'Garden' }], replies: false, letter: false } },
        // With the node, which is to finish today: due only while the node's task is open.
        [due]: { state: 'needs', tasks: [NODE], createdAt: at(1430), updatedAt: at(1400), replyAt: at(1400), messages: [{ id: 'tm-garden0010', at: at(1430), text: 'When is the bed done?', via: 'chat', answer: { text: 'By noon, or on Friday?', at: at(1400) } }] },
      }, { due_date: at(-60) })
      for (const id of [waits, due]) await unfold(id)
      const dot = () => cardOf(waits).querySelector('[data-testid="org-thread-task"] i')?.getAttribute('style') ?? 'no dot'
      const late = () => byTestId(cardOf(due), 'org-thread-overdue')?.textContent ?? ''
      const was = dot()
      expect(was).not.toBe('no dot')
      expect(late()).toContain('A linked task is due')
      cardsDrawn()
      await writeNode({ ...TURN_ENDS, phase: 'COMPLETE' })
      expect(cardsDrawn(), 'those two, and no other').toEqual([waits, due])
      expect(dot(), 'its dot').not.toBe(was)
      expect(late(), 'nothing is due any more').not.toContain('A linked task is due')
    })

    it.runIf(on)('a card whose question was handed to the node says it runs no more, and that the answer is late, as the turn ends', async () => {
      const handed = 'th-garden0006', t = (api.list as OrgThread[]).find((x) => x.id === handed)!
      await mount({ [handed]: { state: 'working', tasks: [], messages: t.messages.map((m) => ({ ...m, answer: { ...m.answer!, interim: true, handedTo: [NODE] } })) } }, { org_role: 'lead', user_status: undefined })
      await unfold(handed)
      const says = () => byTestId(cardOf(handed), 'org-thread-entry-handed')!.textContent
      expect(says()).not.toContain('not running now')
      expect(byTestId(cardOf(handed), 'org-thread-overdue')).toBeNull()
      cardsDrawn()
      await writeNode(TURN_ENDS)
      expect(cardsDrawn()).toEqual([handed])
      expect(says()).toContain('not running now')
      expect(byTestId(cardOf(handed), 'org-thread-overdue')?.textContent).toContain('still waits')
    })

    it('what the list kept over a write of every field no card reads is what a page opened after it draws', async () => {
      await mount()
      await writeNode({
        ...TURN_ENDS, phase: 'COMPLETE', completed_at: at(0), status: 'done', priority: 'immediate', category: 'Yard', project: 'Yard work', source: 'local', description: 'New words', summary: 'New words', note: 'New words',
        due_date: at(-60), starred: true, needs_attention: true, tags: ['yard'], depends_on: ['task-bed-0003'], sprint: 'spring', wait_until: at(-90), wait_reason: 'rain', conversation_log: 'New words', external_url: 'https://example.com/garden',
        user_status: { state: 'waiting', now: 'New words', at: at(0), threads: { needs: 3, answered: 9 } },
      })
      expect(cardsDrawn(), 'all kept').toEqual([])
      const kept = rig.host.querySelector('[data-testid="org-threads"]')!.innerHTML
      await act(async () => { rig.root!.unmount() })
      rig.host.innerHTML = ''
      rig.root = createRoot(rig.host)
      await act(async () => { rig.root!.render(createElement(Pane)) })
      await atRest()
      const ids = (html: string) => { const names = new Map<string, string>(); return html.replace(/_r_[0-9a-z]+_|:r[0-9a-z]+:/g, (x) => names.get(x) ?? (names.set(x, `id${names.size}`), names.get(x)!)) }
      expect(ids(kept) === ids(rig.host.querySelector('[data-testid="org-threads"]')!.innerHTML), 'the same page').toBe(true)
    })
  })
}
