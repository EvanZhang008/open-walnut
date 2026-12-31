/**
 * A value a component keeps while it draws, in the deps of a plain effect, is an effect that can be missed: React drops a draw whose
 * state came out as it was, its effects with it, but keeps the deps that draw noted (web/src/hooks/useCommittedEffect.ts;
 * 2026-12-31: the number on the Threads tab stayed one more than the list beside it). It is safe only where the kept value cannot
 * change without a prop or a state of the component changing too, for then React drops no draw it changed in.
 *
 * So each one is listed here with where its value comes from, or its effect is a useCommittedEffect. A new one fails until somebody
 * has looked: is it made of props, state and stores read through a hook alone? List it with that. Does it read a ref, the clock, the
 * DOM or a module's variable as it draws? Then useCommittedEffect, with a test through helpers/dropped-draw.ts.
 *
 * Not seen by this scan: a value read from a ref, the clock or the DOM while drawing and kept by nothing but a useMemo.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import path from 'node:path'
import { loadSources } from '../helpers/source-files'
import { keepersIn, keptEffects } from '../helpers/kept-value-scan'

const ROOT = path.resolve(import.meta.dirname, '../..')
const PROPS = 'made of props and state alone'
const TASKS = 'made of the task list and the drag\'s own state, both read through hooks'
const STORE = 'made of props and of a store read through a hook'
/** Known to read more than props and state: what is missed when it changes in a dropped draw. */
const KNOWN = (missed: string) => `known: ${missed}`

/** Each kept value that reaches a plain effect: `file component what-keeps-it`, and why that is right, or what it costs. */
const LISTED: Record<string, string> = {
  'components/board/TaskBoardPane.tsx TaskBoardPane refsKept.current': PROPS,
  'components/board/kanban/useTeamSummaries.ts useTeamSummaries wasReady.current': 'made of props and of summaries whose every change draws it by a state of its own',
  'components/chat/ComposerControlsBar.tsx ComposerControlsBarBody inline = useSameByKey': PROPS,
  'components/common/FileThreadLayer.tsx FileThreadLayer liveKeys = useAnsweringKeys': PROPS,
  'components/notes/useEditorAhead.tsx useEditorAhead held.current': PROPS,
  'components/org/OneCardView.tsx OneCardView names.current': KNOWN('it is made of what staysNow() says as it draws; the last part of a card is not brought into view after a press'),
  'components/org/OneCardView.tsx OneCardView drawn.current': KNOWN('it asks staysNow() as it draws; the card he was on is not written down, so a reload opens the one before'),
  'components/org/OrgInlineAnswer.tsx LetterAnswer last.current': STORE,
  'components/org/long-answer.ts useLongAnswers ref.current': 'one for each thread, the thread a prop',
  'components/org/thread-card-boxes.tsx DecisionRow asks.current': STORE,
  'components/org/thread-light-foot.tsx LightAckAll twice.current': 'made of props and of his presses, whose every change draws it through the store of them',
  'components/org/thread-light-opening.tsx LightOpening long.current': 'read once for each answer, the answer a prop',
  'components/org/useNewsLater.ts useNewsLaterIn ref.current': PROPS,
  'components/org/useNewsLater.ts useLiveLater drawn.current': PROPS,
  'components/sessions/EngineSwitch.tsx useEngineSwitchPick purposeRef.current': 'read once for each session, the session a prop',
  'components/sessions/SessionChatHistory.tsx SessionChatHistory { rows: messages, sent: optimisticMessages } = useLiveReaction': PROPS,
  'components/sessions/SessionChatHistory.tsx SessionChatHistory frozenHiddenBlocks = useSelectionFrozenWith': KNOWN('it reads the selection as it draws; blocks all taken over by the record stay in memory till the next one'),
  'components/sessions/SessionChatHistory.tsx SessionChatHistory unloadedBlocks = useSelectionFrozenWith': KNOWN('as frozenHiddenBlocks, for the blocks not loaded'),
  'components/sessions/SessionPanel.tsx SessionPanelBody mountedTarget.current': PROPS,
  'components/sessions/SessionPanel.tsx SessionPanelBody boardHeld.current': STORE,
  'components/sessions/SessionPanel.tsx SessionPanelBody leadTab = useBoardTab': STORE,
  'components/sessions/SessionPathSelector.tsx SessionPathSelector hostView = usePickerHostView': 'made of the hosts\' store, which hands on a new list at each moment the clock changes one (useHostStatus.ts armClock)',
  'components/tasks/TodoPanel.tsx TodoPanel knownTaskIds = useSameSet': TASKS,
  'components/tasks/TodoPanel.tsx TodoPanel customTiers = useFrozenWhile': TASKS,
  'components/tasks/TodoPanel.tsx TodoPanel pinnedTasks = useFrozenWhile': TASKS,
  'components/tasks/TodoPanel.tsx TodoPanel liveGroupKeys = useSameSet': TASKS,
  'components/tasks/TodoPanel.tsx TodoPanel visibleTaskIds = useFrozenWhile': TASKS,
  'components/tasks/TodoPanel.tsx TodoPanel labelProjects = useFrozenWhile': TASKS,
  'components/tasks/TodoPanel.tsx TodoPanel tierChains = useFrozenWhile': TASKS,
  'hooks/useThreadMarks.ts useThreadMarks liveKeysRef.current': PROPS,
  'pages/NotesPage.tsx NotesPage noteConvs = useConversations': 'keeps nothing: hooks/useConversations.ts, which has the name of a hook of the Threads page that does',
  'plugins/PluginDialogHost.tsx PluginDialog bound.current': STORE,
}

let found: Map<string, number[]>
beforeAll(async () => {
  const s = await loadSources(ROOT, ['web/src'])
  const files = new Map(s.files.filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts')).map((f) => [f, s.text(f)]))
  const keepers = keepersIn(new Map([...files].filter(([, t]) => /\.current\s*(\?\?|\|\|)?=[^=]/.test(t))))
  const names = new RegExp(`\\b(${[...keepers].join('|')})\\(|\\.current\\s*(\\?\\?|\\|\\|)?=[^=]`)
  found = new Map([...files].filter(([, t]) => /use(Layout|Insertion)?Effect\(/.test(t) && names.test(t))
    .flatMap(([f, t]) => keptEffects(f, t, keepers).map((e) => [`${f.replace('web/src/', '')} ${e.fn} ${e.keeps}`, e.lines] as const)))
}, 120_000)

describe('a value kept while drawing in the deps of a plain effect', () => {
  it('is listed with where it comes from, or its effect is a useCommittedEffect', () => {
    const missing = [...found].filter(([k]) => !LISTED[k]).map(([k, lines]) => `${k} (effects at ${lines.join(', ')})`)
    expect(missing).toEqual([])
  })
  it('is listed only while it is there', () => {
    expect(Object.keys(LISTED).filter((k) => !found.has(k))).toEqual([])
  })
})

describe('the scan', () => {
  const HOOK = `export function useSame(next: X, key: string) { const kept = useRef({ key, next }); if (kept.current.key !== key) kept.current = { key, next }; return kept.current.next }`
  const keepers = keepersIn(new Map([['web/src/hooks/useSame.ts', HOOK]]))
  const at = (body: string) => keptEffects('web/src/x.tsx', `function Count({ rows }: P) {\n${body}\n}`, keepers).map((e) => e.keeps)

  it('knows a hook that hands back what it kept', () => { expect([...keepers]).toEqual(['useSame']) })
  it.each([
    ['a kept value', 'const ids = useSame(count(rows), rows.join()); useEffect(() => { say(ids) }, [ids])', ['ids = useSame']],
    ['a value made of one, by a memo', 'const ids = useSame(count(rows), ""); const n = useMemo(() => ids.size, [ids]); useLayoutEffect(() => { say(n) }, [node, n])', ['ids = useSame']],
    ['a callback keyed on one', 'const ids = useSame(count(rows), ""); const tell = useCallback(() => say(ids), [ids]); useEffect(() => { tell() }, [tell])', ['ids = useSame']],
    ['a ref written under a condition', 'const seen = useRef(0); if (rows.length > 3) seen.current = rows.length; const n = seen.current; useEffect(() => { say(n) }, [n])', ['seen.current']],
    ['the ref itself in the deps', 'const seen = useRef(0); if (down && seen.current === 0) seen.current = now(); useEffect(() => { say() }, [seen.current])', ['seen.current']],
  ])('finds %s', (_name, body, keeps) => { expect(at(body)).toEqual(keeps) })
  it.each([
    ['its effect a useCommittedEffect', 'const ids = useSame(count(rows), ""); useCommittedEffect(() => { say(ids) }, [ids])'],
    ['made once', 'const box = useRef<Box | null>(null); if (!box.current) box.current = new Box(); const b = box.current; useEffect(() => b.on(), [b])'],
    ['written at every draw', 'const last = useRef(rows); last.current = rows; useEffect(() => { say() }, [rows])'],
    ['read only when something is called', 'const seen = useRef(0); if (rows.length) seen.current = 1; const tell = useCallback(() => say(seen.current), []); useEffect(() => { tell() }, [tell])'],
    ['kept, and in no deps', 'const ids = useSame(count(rows), ""); useEffect(() => { say(rows) }, [rows]); return ids'],
  ])('passes one %s', (_name, body) => { expect(at(body)).toEqual([]) })
})
