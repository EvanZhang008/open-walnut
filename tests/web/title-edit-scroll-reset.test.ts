/**
 * The title span's sideways scroll is put back as an edit ends, and only then
 * (web/src/components/tasks/useInlineTitleEdit.ts). Editing scrolls the overflow:hidden span to keep
 * the caret in view, and a scroll left on a nowrap+ellipsis span paints as a blank title. A write
 * on every title a push brings would force a layout of the whole page right after the push's commit,
 * which is costly on a heavy Home page (tests/e2e/browser/home-task-push-reads.ts).
 *
 * Mounted for real (linkedom + the web app's own React); every write of the span's scrollLeft counted.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLElement
/** Each write of the span's scrollLeft, and its scroll now. */
const writes: number[] = []
const scroll = { left: 0 }

// The document, then the hook's module, while the file is collected: a cold import inside a
// beforeAll races the hook's limit on a loaded host (before-all-cold-import-ratchet.test.ts).
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  for (const k of ['Node', 'Element', 'HTMLElement', 'Event']) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
  Object.assign(dom.document, { getSelection: () => ({ removeAllRanges() {}, addRange() {} }), createRange: () => ({ selectNodeContents() {}, collapse() {}, setStart() {} }) })
  ;(dom.window as unknown as { getSelection: () => unknown }).getSelection = () => ({ removeAllRanges() {}, addRange() {} })
  Object.defineProperty((dom.window as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype, 'scrollLeft', {
    configurable: true,
    get: () => scroll.left,
    set: (v: number) => { writes.push(v); scroll.left = v },
  })
}
const { useInlineTitleEdit } = await import('../../web/src/components/tasks/useInlineTitleEdit')

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  writes.length = 0
  scroll.left = 0
})

type Edit = ReturnType<typeof useInlineTitleEdit>
let edit: Edit

function Row({ title }: { title: string }) {
  edit = useInlineTitleEdit({ id: 't1', title }, () => {})
  return createElement('span', edit.titleProps)
}

async function mount(title: string) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(createElement(Row, { title })) })
}

describe('the title span\'s sideways scroll', () => {
  it('writes none for a title a push changes while it is not edited', async () => {
    await mount('Plan the week')
    await act(async () => { root!.render(createElement(Row, { title: 'Plan the week again' })) })
    await act(async () => { root!.render(createElement(Row, { title: 'Plan the month' })) })
    expect(host.textContent).toBe('Plan the month')
    expect(writes).toEqual([])
  })

  for (const how of ['commitEdit', 'cancelEdit'] as const) {
    it(`is put back to 0 once as an edit ends (${how})`, async () => {
      await mount('A long title the caret scrolled along')
      await act(async () => { edit.startEdit() })
      expect(edit.isEditing).toBe(true)
      // Typing at the end scrolled the span.
      scroll.left = 140
      await act(async () => { edit[how]() })
      expect(edit.isEditing).toBe(false)
      expect(writes).toEqual([0])
      expect(scroll.left).toBe(0)
      // A push after the edit ended writes nothing more.
      await act(async () => { root!.render(createElement(Row, { title: 'Renamed elsewhere' })) })
      expect(writes).toEqual([0])
    })
  }

  it('a push that lands during an edit leaves the put back to the edit\'s end', async () => {
    await mount('Before')
    await act(async () => { edit.startEdit() })
    await act(async () => { root!.render(createElement(Row, { title: 'Changed elsewhere' })) })
    expect(writes).toEqual([])
    await act(async () => { edit.cancelEdit() })
    expect(writes).toEqual([0])
  })
})
