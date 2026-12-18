/**
 * The real ChatInput mounted by react-dom on a linkedom document, driven as a person drives it:
 * shared by the draft tests that mount several boxes of one key (sent-draft-every-box,
 * refused-words-stored). Each test file keeps its own storage shim and module mocks (vi.mock is
 * hoisted per file), and imports React and ChatInput itself, so the mocks apply to them.
 */
import { vi } from 'vitest'
import type { createElement as CreateElement, act as Act } from '../../../web/node_modules/react/index.js'
import type { createRoot as CreateRoot, Root } from '../../../web/node_modules/react-dom/client.js'

export interface BoxDeps<P> {
  doc: Document
  createElement: typeof CreateElement
  act: typeof Act
  createRoot: typeof CreateRoot
  ChatInput: (props: P) => unknown
}

function reactProps(node: Element): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  if (!key) throw new Error('no React props on the node')
  return (node as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key]!
}

/**
 * linkedom's textarea has no selection. A dictation's landing places its caret in the task of its
 * write (web/src/utils/dictation-landing.ts, R1), so a test that lands words in the real composer
 * gives the document's textareas one, kept for each box as an engine keeps it: at the end of the
 * text until placed, at the end again after a script writes another text (so a landing that
 * places no caret is seen: the caret is at the end of the box), and behind the text
 * setRangeText puts in.
 */
export function giveTextareasASelection(doc: Document): void {
  const proto = Object.getPrototypeOf(doc.createElement('textarea')) as Record<string, unknown>
  if (typeof proto.setSelectionRange === 'function') return
  const carets = new WeakMap<object, { from: number; to: number }>()
  const caretOf = (el: { value: string }) => carets.get(el) ?? { from: el.value.length, to: el.value.length }
  const value = Object.getOwnPropertyDescriptor(proto, 'value')
  if (value?.get && value.set) {
    const { get, set } = value
    Object.defineProperty(proto, 'value', {
      configurable: true,
      get,
      set(this: object, next: string) { if (get.call(this) !== next) carets.delete(this); set.call(this, next) },
    })
  }
  Object.defineProperties(proto, {
    selectionStart: { configurable: true, get(this: { value: string }) { return caretOf(this).from } },
    selectionEnd: { configurable: true, get(this: { value: string }) { return caretOf(this).to } },
    setSelectionRange: { configurable: true, value(this: object, from: number, to: number) { carets.set(this, { from, to }) } },
    setRangeText: {
      configurable: true,
      value(this: { value: string }, text: string, start: number, end: number, mode?: string) {
        const was = caretOf(this)
        this.value = this.value.slice(0, start) + text + this.value.slice(end)
        const behind = start + text.length
        const moved = (pos: number) => (pos >= end ? pos + text.length - (end - start) : Math.min(pos, behind))
        carets.set(this, mode === 'end' ? { from: behind, to: behind } : mode === 'start' ? { from: start, to: start } : mode === 'select' ? { from: start, to: behind } : { from: moved(was.from), to: moved(was.to) })
      },
    },
  })
  if (typeof proto.focus !== 'function') Object.defineProperty(proto, 'focus', { configurable: true, value() {} })
}

export function deferred() {
  let resolve!: (ok: boolean) => void
  const promise = new Promise<boolean>((r) => { resolve = r })
  return { promise, resolve }
}

export function composerHarness<P extends { onSend?: unknown }>(deps: () => BoxDeps<P>) {
  /** One composer, mounted and unmounted at will (a card that leaves and is drawn again). */
  function box() {
    const { doc, createElement, act, createRoot, ChatInput } = deps()
    const el = doc.createElement('div')
    doc.body.appendChild(el)
    let root: Root | null = null
    const ta = () => el.querySelector('textarea') as unknown as HTMLTextAreaElement
    const draw = (props: Partial<P>) => root!.render(createElement(ChatInput as never, { onSend: vi.fn(), ...props } as never))
    return {
      async mount(props: Partial<P>) {
        root = createRoot(el as unknown as Element)
        await act(async () => { draw(props) })
      },
      async render(props: Partial<P>) { await act(async () => { draw(props) }) },
      async unmount() { await act(async () => { root!.unmount() }); root = null },
      /** What it shows: React writes a mount's text to `defaultValue`, a later change to `value`. */
      text(): string { const t = ta(); return t.value || t.defaultValue || '' },
      textarea: ta,
      async type(text: string) { await act(async () => { reactProps(ta() as unknown as Element).onChange!({ target: { value: text } }) }) },
      async send() { await act(async () => { reactProps(el.querySelector('.chat-send-btn-icon')!).onClick!() }) },
    }
  }
  /** linkedom has no focus: the caret is on `el` until the returned call. */
  function focusOn(el: Element): () => void {
    const { doc } = deps()
    Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => el })
    return () => { delete (doc as unknown as { activeElement?: unknown }).activeElement }
  }
  /**
   * Move the FAKE clock on by `ms` and run what came due (the box's debounced save, a send's
   * settle), inside act: exact, and no real time passes. Never a sleep: it refuses to run unless
   * the test turned fake timers on (tests/core/fixed-sleep-wait-guard.test.ts).
   */
  async function advanceClock(ms: number) {
    if (!vi.isFakeTimers()) throw new Error('advanceClock needs vi.useFakeTimers(): it moves the fake clock, it never sleeps')
    await deps().act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  }
  async function settle(d: ReturnType<typeof deferred>, ok: boolean) { await deps().act(async () => { d.resolve(ok); await d.promise }) }
  return { box, focusOn, advanceClock, settle }
}
