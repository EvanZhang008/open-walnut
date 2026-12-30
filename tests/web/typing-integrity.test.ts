/**
 * The typing record's verdict on a write to the box (web/src/utils/typing-integrity.ts): code
 * that takes away typed text is an overwrite, an "@" or "/" query replaced by what was picked
 * from its menu is not, so a mention pick must never count as lost text.
 */
import { describe, it, expect } from 'vitest'
import { removedSpan, isTypedKey, dropShape, emptyWindow, sumWindows } from '../../web/src/utils/typing-integrity'

describe('removedSpan', () => {
  it('a write that only adds takes nothing', () => {
    expect(removedSpan('hello', 'hello world')).toEqual({ taken: 0, pick: false })
    expect(removedSpan('fix /com', 'fix /commit ')).toEqual({ taken: 0, pick: false })
  })
  it('older text put back is an overwrite', () => {
    expect(removedSpan('hello world', 'hello')).toEqual({ taken: 6, pick: false })
    expect(removedSpan('abc def', 'abd def')).toEqual({ taken: 1, pick: false })
    // Text typed before the query, cut with it, is still lost text.
    expect(removedSpan('note: thanks @bob', 'note: @[Slack · Bob] ').pick).toBe(false)
  })
  it('a mention or slash pick replacing its query is not', () => {
    expect(removedSpan('hello @bob', 'hello @[Slack · Bob] ')).toMatchObject({ pick: true })
    expect(removedSpan('@bob more', '@[Slack · Bob] more')).toMatchObject({ pick: true })
    expect(removedSpan('line one\n/rev', 'line one\n/review ')).toEqual({ taken: 0, pick: false })
    expect(removedSpan('run /cmt now', 'run /commit now')).toMatchObject({ pick: true })
  })
})

describe('isTypedKey', () => {
  // A stand-in element: the verdict reads only tagName, type, classList, closest and isContentEditable.
  const box = (o: { tag?: string; cls?: string[]; inside?: string } = {}) => ({
    tagName: o.tag ?? 'TEXTAREA',
    classList: { contains: (c: string) => (o.cls ?? []).includes(c) },
    closest: (sel: string) => (o.inside && sel === o.inside ? {} : null),
    isContentEditable: false,
  }) as unknown as HTMLElement
  const key = (target: HTMLElement, k = 'a') => ({ key: k, target, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, keyCode: 65 }) as unknown as KeyboardEvent

  it('a key typed into a composer box counts', () => {
    expect(isTypedKey(key(box()))).toBe(true)
    expect(isTypedKey(key(box({ tag: 'INPUT' })))).toBe(true)
  })
  it('a key typed into a terminal is the terminal\'s, never a lost key', () => {
    // xterm cancels every key on its helper textarea and writes it to the pty itself.
    expect(isTypedKey(key(box({ cls: ['xterm-helper-textarea'] })))).toBe(false)
  })
  it('a key inside a widget that says it owns its keys does not count', () => {
    expect(isTypedKey(key(box({ inside: '[data-owns-keys]' })))).toBe(false)
  })
  // The one rule for a place the person types in (focus-unless-typing.ts isTypingPlace, its table in
  // focus-unless-typing.test.ts). isTypedKey must follow that rule and keep no copy of its own, so a
  // reset, an image and a hidden input never count as text boxes.
  it.each([
    ['a text input', 'text', true],
    ['an input with no type', undefined, true],
    ['a reset input', 'reset', false],
    ['an image input', 'image', false],
    ['a hidden input', 'hidden', false],
    ['a checkbox', 'checkbox', false],
  ])('a key on %s', (_name, type, counts) => {
    expect(isTypedKey(key({ ...box({ tag: 'INPUT' }), type } as unknown as HTMLElement))).toBe(counts)
  })
})

describe('dropShape: a dropped key says what its box looked like', () => {
  // A stand-in box: the shape reads isConnected, maxLength, value, tagName and className.
  const area = (o: { value?: string; connected?: boolean; max?: number } = {}) => ({
    tagName: 'TEXTAREA', className: 'composer-input', isConnected: o.connected ?? true, maxLength: o.max ?? -1, value: o.value ?? '',
  }) as unknown as HTMLTextAreaElement
  const pressed = (box: HTMLTextAreaElement, before: string, k = 'a', repeat = false) => ({ at: 100, ev: { key: k, repeat }, box, before })

  it('names the box and each way a key can end with no input event', () => {
    expect(dropShape(pressed(area({ connected: false }), ''), -Infinity)).toBe('textarea.composer-input (box replaced)')
    expect(dropShape(pressed(area(), ''), 150)).toBe('textarea.composer-input (input went to another box)')
    expect(dropShape(pressed(area({ value: 'abc', max: 3 }), 'abc'), -Infinity)).toBe('textarea.composer-input (box full)')
    expect(dropShape(pressed(area({ value: 'ab' }), 'ab', 'c', true), -Infinity)).toBe('textarea.composer-input (held key)')
    expect(dropShape(pressed(area({ value: 'ab' }), 'ab', 'c'), -Infinity)).toBe('textarea.composer-input (text unchanged, no keypress)')
    expect(dropShape(pressed(area({ value: 'abc' }), 'ab', 'c'), -Infinity)).toBe('textarea.composer-input (text changed with no insert, 2 to 3 characters, no keypress)')
    // The letter is in the text already: only the length and the delete say what happened.
    expect(dropShape({ ...pressed(area({ value: 'ca' }), 'cab', 'c'), char: true, edits: ['deleteContentBackward'] }, -Infinity))
      .toBe('textarea.composer-input (text changed with no insert, 3 to 2 characters, keypress came, deleteContentBackward)')
  })
  it('an input on another box before the key does not count as its text', () => {
    expect(dropShape(pressed(area({ value: 'ab' }), 'ab', 'c'), 50)).toBe('textarea.composer-input (text unchanged, no keypress)')
  })
  it('the windows a test sums keep each dropped key\'s shape', () => {
    const a = { ...emptyWindow(), dropped: 1, droppedAt: ['textarea.composer-input (text unchanged)'] }
    expect(sumWindows(a, emptyWindow()).droppedAt).toEqual(['textarea.composer-input (text unchanged)'])
  })
})
