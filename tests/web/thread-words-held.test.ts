/**
 * A card whose title or Description he is writing keeps its row and its place until the last field on
 * it closes (web/src/components/org/thread-words-held.ts), and the field keeps his words through an
 * Escape of the IME and saves nothing untouched (thread-words-edit.tsx WordsField). Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement as h } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

// The field itself is not what is tested: its props are, as the box hands them its keys.
const field: { props: Record<string, any> } = { props: {} }
vi.mock('@/components/common/BoxMic', () => ({ MicInput: (p: Record<string, any>) => { field.props = p; return null } }))

const { heldRows, holdWords, holdWritten, useHeldRows } = await import('../../web/src/components/org/thread-words-held')
const { WordsField } = await import('../../web/src/components/org/thread-words-edit')
const { placesIn } = await import('../../web/src/components/org/stay-places')
const { threadLists } = await import('../../web/src/components/org/useThreadLists')
type Thread = import('../../web/src/api/org-threads').OrgThread

const at = '2026-12-06T09:00:00.000Z'
const row = (id: string, more: Partial<Thread> = {}) => ({ id, title: `Title of ${id}`, state: 'answered', createdAt: at, updatedAt: at, messages: [], ...more }) as unknown as Thread
const BEANS = row('th-beans0000001', { description: 'Where the beans go.' })
const PEAS = row('th-peas00000001')
const groups = (over: Record<string, Thread[]>) => ({ needs: [], read: [], working: [], waiting: [], known: [], finished: [], done: [], archived: [], ...over }) as unknown as Parameters<typeof holdWritten>[0]

let root: ReturnType<typeof createRoot>
let held: readonly Thread[] = []
const Reads = () => { held = useHeldRows(); return null }
const draw = (...nodes: any[]) => act(async () => { root.render(h('div', null, h(Reads), ...nodes)) })
beforeEach(() => {
  const { window, document } = parseHTML('<!doctype html><html><body><div id="r"></div></body></html>')
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true })
  root = createRoot(document.getElementById('r') as never)
})
afterEach(async () => { await act(async () => { root.unmount() }) })

describe('the holds', () => {
  it('two fields on one card are two holds: the end of one keeps the card held by the other', async () => {
    await draw()
    let title = () => {}
    let description = () => {}
    await act(async () => { title = holdWords(BEANS); description = holdWords(BEANS) })
    await act(async () => title())
    expect(held.map((t) => t.id)).toEqual([BEANS.id])
    await act(async () => description())
    expect(held).toEqual([])
  })

  it('a held row is as it was but for its own words, in every list made of the rows', () => {
    const now = Date.parse(at) + 60_000
    const live = [PEAS, { ...BEANS, title: 'Runner beans', closed: { how: 'acked', at, by: 'human' }, snoozed: { until: '2026-12-09T09:00:00.000Z' } } as unknown as Thread]
    const lists = (rows: readonly Thread[]) => { const l = threadLists(rows, now, false, true, new Set()); return Object.fromEntries((['open', 'hidden', 'snoozed', 'triage'] as const).map((k) => [k, l[k].some((t) => t.id === BEANS.id)])) }
    const rows = heldRows(live, [BEANS], live)!
    expect(rows[1]).toMatchObject({ title: 'Runner beans', description: 'Where the beans go.', updatedAt: at })
    expect(rows[1]!.closed).toBeUndefined()
    expect(rows[0]).toBe(PEAS)
    expect(lists(live)).not.toEqual(lists([PEAS, BEANS]))
    expect(lists(rows)).toEqual(lists([PEAS, BEANS]))
    expect(heldRows(live, [], live)).toBe(live)
    // The same id as another task's card is another card.
    expect(heldRows(live, [{ ...BEANS, owner: { task_id: 'other' } } as unknown as Thread], live)).toEqual(live)
    // Gone from the rows (a card of a task below no longer for him): kept by the list that drew it, never brought to another.
    expect(heldRows([PEAS], [BEANS], [BEANS, PEAS])).toEqual([PEAS, BEANS])
    expect(heldRows([PEAS], [BEANS], [PEAS])).toEqual([PEAS])
  })

  it('a card in Pending triage while its row is held is never drawn in a group as well', () => {
    const was = placesIn(groups({ waiting: [BEANS, PEAS] }))
    expect(holdWritten(groups({ waiting: [PEAS] }), was, [BEANS]).waiting).toEqual([PEAS])
    // A group read from more than the row (its task began to work): back where it was drawn, once.
    const back = holdWritten(groups({ working: [BEANS], waiting: [PEAS] }), was, [BEANS])
    expect([back.working, back.waiting]).toEqual([[], [BEANS, PEAS]])
  })
})

describe('the field', () => {
  const press = (nativeEvent: { isComposing: boolean; keyCode?: number }) => act(async () => { field.props.onKeyDown({ key: 'Escape', nativeEvent, preventDefault() {}, stopPropagation() {} }) })
  it('an Escape of the IME ends its composition, not the edit; his own Escape ends it', async () => {
    const onDone = vi.fn()
    await draw(h(WordsField as any, { t: BEANS, state: { update: vi.fn() }, what: 'title', onDone }))
    await act(async () => field.props.setText('Half a tit'))
    await press({ isComposing: true })
    await press({ isComposing: false, keyCode: 229 })
    expect(onDone).not.toHaveBeenCalled()
    expect(field.props.value).toBe('Half a tit')
    await press({ isComposing: false, keyCode: 27 })
    expect(onDone).toHaveBeenCalledWith(true)
  })

  it('leaving it untouched saves nothing, a title kept with two spaces in it too', async () => {
    const update = vi.fn(async () => true)
    const onDone = vi.fn()
    await draw(h(WordsField as any, { t: row('th-two000000001', { title: 'Bean  poles' }), state: { update }, what: 'title', onDone }))
    await act(async () => field.props.onBlur())
    expect(update).not.toHaveBeenCalled()
    expect(onDone).toHaveBeenCalledWith(false)
  })
})
