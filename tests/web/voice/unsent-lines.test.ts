/**
 * The lines about takes that did not become a message (web/src/voice/unsent-lines.ts) are the
 * page's: a session's panel is made anew when another session is shown, and what was said just
 * before must still be told. Words never leave the screen for a later take.
 */
import { describe, expect, it, vi } from 'vitest'
import { LINES_MAX, UnsentLines } from '../../../web/src/voice/unsent-lines'

const take = () => ({ blob: new Blob(['x']), format: 'webm' })
const words = (text: string) => ({ note: `Heard, not sent: "${text}"`, words: text })
const none = { note: 'No words found in what you said. Recording saved.', words: null }

describe('the lines of words not sent', () => {
  it('tell who listens, and each keeps its take for hearing it again', () => {
    const lines = new UnsentLines()
    const heard = vi.fn()
    const off = lines.subscribe(heard)
    const first = take()
    const id = lines.add(first, words('one'), 'a')
    expect(heard).toHaveBeenCalledTimes(1)
    expect(lines.all()).toEqual([{ id, note: 'Heard, not sent: "one"', words: 'one', sessionId: 'a' }])
    expect(lines.takeOf(id)).toBe(first)
    lines.remove(id)
    expect(lines.all()).toEqual([])
    expect(lines.takeOf(id)).toBeUndefined()
    off()
    lines.add(take(), none, null)
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('past the most shown at once the oldest goes, one without words first, never the one just added', () => {
    const lines = new UnsentLines()
    const a = lines.add(take(), words('one'), 'a')
    const b = lines.add(take(), none, 'a')
    const c = lines.add(take(), words('three'), 'a')
    expect(lines.all()).toHaveLength(LINES_MAX)
    const d = lines.add(take(), words('four'), 'a')
    expect(lines.all().map((l) => l.id)).toEqual([a, c, d])
    expect(lines.takeOf(b)).toBeUndefined()
    // Three with words, and one without comes: the oldest words give way, not the news.
    const e = lines.add(take(), none, 'a')
    expect(lines.all().map((l) => l.id)).toEqual([c, d, e])
  })

  it('the lines of another session do not push this one\'s out', () => {
    const lines = new UnsentLines()
    const other = lines.add(take(), words('said in another session'), 'b')
    const ids = [1, 2, 3].map((n) => lines.add(take(), words(`here ${n}`), 'a'))
    expect(lines.all().map((l) => l.id)).toEqual([other, ...ids])
    const fourth = lines.add(take(), words('here 4'), 'a')
    expect(lines.all().map((l) => l.id)).toEqual([other, ids[1], ids[2], fourth])
  })

  it('a session is given its own lines and no session\'s, the same array while only another one\'s change', () => {
    const lines = new UnsentLines()
    expect(lines.shownIn('a')).toBe(lines.shownIn('a'))
    const mine = lines.add(take(), words('here'), 'a'), anyone = lines.add(take(), words('left behind'), null)
    const given = lines.shownIn('a')
    expect(given.map((l) => l.id)).toEqual([mine, anyone])
    const other = lines.add(take(), words('there'), 'b')
    expect(lines.shownIn('a')).toBe(given)
    expect(lines.shownIn('b').map((l) => l.id)).toEqual([anyone, other])
    lines.reword(mine, words('said again'))
    expect(lines.shownIn('a').map((l) => l.words)).toEqual(['said again', 'left behind'])
    lines.remove(mine)
    lines.remove(anyone)
    expect(lines.shownIn('a')).toEqual([])
  })

  it('a line about a sound only goes when they speak in its session, but not while its take is heard again', () => {
    const lines = new UnsentLines()
    const kept = lines.add(take(), words('one'), 'a')
    const sound = lines.add(take(), { ...none, passing: true }, 'a')
    const other = lines.add(take(), { ...none, passing: true }, 'b')
    const done = lines.hearing(sound)!
    // A second press while it is heard does nothing.
    expect(lines.hearing(sound)).toBeNull()
    lines.spoke('a')
    expect(lines.all().map((l) => l.id)).toEqual([kept, sound, other])
    // What came of it replaces the line, in its session.
    lines.reword(sound, words('found after all'))
    done()
    lines.spoke('a')
    expect(lines.all().map((l) => [l.id, l.words, l.sessionId])).toEqual([[kept, 'one', 'a'], [sound, 'found after all', 'a'], [other, null, 'b']])
    lines.spoke('b')
    expect(lines.all().map((l) => l.id)).toEqual([kept, sound])
  })

  it('a line that is gone is not brought back by what its take was heard to say', () => {
    const lines = new UnsentLines()
    const id = lines.add(take(), none, null)
    lines.remove(id)
    lines.reword(id, words('late'))
    expect(lines.all()).toEqual([])
    expect(lines.hearing(id)).toBeNull()
  })
})
