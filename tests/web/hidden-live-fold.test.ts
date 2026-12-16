/**
 * The "Hidden by Walnut" fold under a reply still being written (SessionMessage HiddenLinesFold, src/lib/card-lines-out.ts
 * liveHiddenLines), and the reply's words beside it (2026-12-16, three findings of the phone port's review):
 *  1. the hold read the hidden text's last line, not the reply's: a card line with words after it was held as a half
 *     line for the rest of the turn;
 *  2. the tasks line's hold (message-about.ts stripAboutTag) ignored code fences: code lines after a `<walnut-about`
 *     inside a code block vanished while they streamed and came back;
 *  3. a tasks line written over several lines reached the fold character by character.
 * The guard over the class: each reply below is streamed character by character, the row read as the chat reads it
 * (its words: the stream's strip, then the row's own; its fold: liveHiddenLines), and at every character no line the
 * fold shows is half (each is a line of the saved row's fold) and nothing it showed goes later; nothing the words
 * showed whole goes later either. Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { liveHiddenLines, withoutHeldLines } from '../../src/lib/card-lines-out'
import { hiddenLinesOf, stripTurnMarker } from '../../src/lib/turn-end-marker'
import { splitInternalLines } from '../../src/lib/internal-lines'
import { readAboutTag, stripAboutTag } from '../../src/core/org/message-about'

const CARD = '<walnut-card thread="th-00000000be01" state="done" summary="x"/>'
const FINDING_1 = `Working.\n${CARD}\nThe beds are dug.`
const FINDING_2 = 'Here is the tag:\n```\n<walnut-about\ntasks="mvm0n3bu-6910"\nmore code\n```\nThe beds are dug.'
const FINDING_3 = 'Done.\n<walnut-about\ntasks="mvm0n3bu-6910"\n/>'

/** A live row as the chat reads it: the stream's strip (StreamingBlockView streamReplyText), then the row's own. */
const liveShown = (soFar: string) => stripTurnMarker(stripTurnMarker(soFar, true), false)
const liveFold = (soFar: string) => liveHiddenLines(soFar, liveShown(soFar))
/** The saved row's fold: the server's hidden lines, then those the row's own read takes out (history-parse.ts). */
const savedFold = (raw: string) => {
  const split = splitInternalLines(raw)
  const text = readAboutTag(split.text).text
  return [split.hidden ?? '', hiddenLinesOf(text, stripTurnMarker(text, false))].filter((t) => t.trim()).join('\n')
}
const linesOf = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean)

/** At every character: the fold shows whole lines of the saved fold only, and keeps each; the words keep each whole line. */
function walk(raw: string): void {
  const saved = new Set(linesOf(savedFold(raw)))
  let before: string[] = []
  let shownBefore: string[] = []
  for (let n = 1; n <= raw.length; n++) {
    const soFar = raw.slice(0, n)
    const fold = linesOf(liveFold(soFar))
    for (const l of fold) expect(saved.has(l), `at ${n}: "${l}" is no line of the saved fold`).toBe(true)
    for (const l of before) expect(fold, `at ${n}: "${l}" went from the fold`).toContain(l)
    before = fold
    // The words: every line drawn whole (a line break after it) stays drawn.
    const shown = liveShown(soFar).split('\n')
    for (const l of shownBefore.slice(0, -1).filter((x) => x.trim())) expect(shown, `at ${n}: "${l}" went from the words`).toContain(l)
    shownBefore = shown
  }
  expect(linesOf(liveFold(raw)).every((l) => saved.has(l))).toBe(true)
}

describe('finding 1: a card line is held only while it is the reply\'s last line still being written', () => {
  it('a card line with words after it is in the fold while the reply is still being written', () => {
    expect(liveFold(FINDING_1)).toBe(CARD)
    expect(withoutHeldLines(CARD, FINDING_1)).toBe(CARD)
  })

  it('as the reply\'s open last line it is held, half or whole; once a line break follows it shows', () => {
    for (let n = 'Working.\n'.length + 1; n <= `Working.\n${CARD}`.length; n++) expect(liveFold(FINDING_1.slice(0, n)), `at ${n}`).toBe('')
    expect(liveFold(`Working.\n${CARD}\n`)).toBe(CARD)
  })

  it('a card tag over several lines is held whole until its line closes and a line break follows', () => {
    const tag = '<walnut-card\n  thread="th-00000000be01"\n  state="done"\n/>'
    expect(liveFold(`The beds are dug.\n${tag}`)).toBe('')
    expect(linesOf(liveFold(`The beds are dug.\n${tag}\nMulch next.`))).toEqual(linesOf(tag))
  })

  it('character by character, with a report and a marker after it too', () => {
    walk(FINDING_1)
    walk(`The beds are dug.\n${CARD}`)
    walk('The beds are dug.\n<walnut-card\n  thread="th-00000000be01"\n  state="done"\n/>\nMulch next.')
    walk(`The beds are dug.\n${CARD}\n\nFOR_USER_STATE: working\nFOR_USER_NOW: /home/garden/plan.md\n<walnut-turn status="agent-ack"/>`)
  })
})

describe('finding 2: a tasks line inside a code block is code, never held', () => {
  it('the hold reads fences, one line or several', () => {
    expect(stripAboutTag('Code:\n```\n<walnut-ab', true)).toBe('Code:\n```\n<walnut-ab')
    expect(stripAboutTag('Code:\n```\n<walnut-about\nline a\nline b', true)).toBe('Code:\n```\n<walnut-about\nline a\nline b')
    // Outside a fence it is held as before, and after a fence that closed.
    expect(stripAboutTag('Code:\n<walnut-ab', true)).toBe('Code:')
    expect(stripAboutTag('```\nx\n```\n<walnut-about\ntasks="mvm0n3bu-69', true)).toBe('```\nx\n```')
  })

  it('character by character, every code line stays once drawn', () => {
    walk(FINDING_2)
    for (let n = FINDING_2.indexOf('<walnut'); n <= FINDING_2.length; n++) {
      const soFar = FINDING_2.slice(0, n)
      expect(stripAboutTag(soFar, true), `at ${n}`).toBe(soFar)
    }
  })
})

describe('finding 3: a tasks line written over several lines never reaches the fold', () => {
  it('held while it is written, and left out once closed, as the saved row leaves it out', () => {
    expect(liveFold('Done.\n<walnut-about\ntasks="mvm0n3bu-69')).toBe('')
    expect(liveFold(FINDING_3)).toBe('')
    expect(savedFold(FINDING_3)).toBe('')
  })

  it('a tasks line above the report is never in the fold, while written or once saved (review round 2)', () => {
    const above = 'The beds are dug.\n<walnut-about tasks="mvm0n3bu-6910"/>\nFOR_USER_STATE: done\nFOR_USER_NOW: nothing\nFOR_USER_BRIEF: the beds'
    expect(linesOf(liveFold(above))).not.toContain('<walnut-about tasks="mvm0n3bu-6910"/>')
    walk(above)
    walk('The beds are dug.\n<walnut-about tasks="mvm0n3bu-6910"/>\n\nth-1b2c3d4e5f60: done | the beds\nFOR_USER_STATE: done')
  })

  it('character by character, alone and after a report', () => {
    walk(FINDING_3)
    walk('The beds are dug.\nFOR_USER_STATE: working\n<walnut-about\ntasks="mvm0n3bu-6910"\n/>')
  })

  it('the held end of a reply takes a tasks line over several lines whole off a hidden text that has it', () => {
    expect(withoutHeldLines('FOR_USER_STATE: working\n<walnut-about\ntasks="mvm0n3bu-69', 'Done.\nFOR_USER_STATE: working\n<walnut-about\ntasks="mvm0n3bu-69')).toBe('FOR_USER_STATE: working')
  })
})

describe('the shared cases the phone ports (tests/fixtures/hidden-lines/no-card-lines.json liveFold)', () => {
  const { liveFold: cases } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../fixtures/hidden-lines/no-card-lines.json'), 'utf8')) as {
    liveFold: Array<{ name: string; raw: string; hidden: string; drawn: string }>
  }
  it('has cases', () => expect(cases.length).toBeGreaterThan(4))
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(withoutHeldLines(c.hidden, c.raw)).toBe(c.drawn)
    expect(liveFold(c.raw)).toBe(c.drawn)
    // `hidden` is what the strips take out of `raw` as the live row reads it.
    expect(hiddenLinesOf(stripAboutTag(c.raw, true), liveShown(c.raw))).toBe(c.hidden)
  })
})
