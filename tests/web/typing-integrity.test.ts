/**
 * The typing record's verdict on a write to the box (web/src/utils/typing-integrity.ts): code
 * that takes away typed text is an overwrite, an "@" or "/" query replaced by what was picked
 * from its menu is not (2026-11-11: the first real window counted two mention picks as lost).
 */
import { describe, it, expect } from 'vitest'
import { removedSpan, isTypedKey } from '../../web/src/utils/typing-integrity'

describe('removedSpan', () => {
  it('a write that only adds takes nothing', () => {
    expect(removedSpan('hello', 'hello world')).toEqual({ taken: 0, pick: false })
    expect(removedSpan('fix /com', 'fix /commit ')).toEqual({ taken: 0, pick: false })
  })
  it('older text put back is an overwrite', () => {
    expect(removedSpan('hello world', 'hello')).toEqual({ taken: 6, pick: false })
    expect(removedSpan('abc def', 'abd def')).toEqual({ taken: 1, pick: false })
    // Text typed before the query, cut with it, is still lost text.
    expect(removedSpan('note: thanks @gia', 'note: @[Slack · Gia] ').pick).toBe(false)
  })
  it('a mention or slash pick replacing its query is not', () => {
    expect(removedSpan('hello @gia', 'hello @[Slack · Gia] ')).toMatchObject({ pick: true })
    expect(removedSpan('@gia more', '@[Slack · Gia] more')).toMatchObject({ pick: true })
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
})
