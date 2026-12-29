/**
 * The lines about takes that did not become a message (web/src/voice/unsent-lines.ts) are the
 * page's: a session's panel is made anew when another session is shown, and what was said just
 * before must still be told. Words never leave the screen for a later take.
 */
import { describe, expect, it, vi } from 'vitest'
import { lineWords, LINES_MAX, UnsentLines } from '../../../web/src/voice/unsent-lines'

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

  it('of the lines about a sound only one is shown, and it says where the earlier ones are', () => {
    const lines = new UnsentLines()
    const said = lines.add(take(), words('one'), 'a')
    const other = lines.add(take(), { ...none, passing: true }, 'b')
    lines.add(take(), { ...none, passing: true }, 'a')
    const again = lines.add(take(), { ...none, passing: true }, 'a')
    const done = lines.hearing(again)!
    const last = lines.add(take(), { ...none, passing: true }, 'a')
    // One being heard again stays for what comes of it.
    expect(lines.all().map((l) => l.id)).toEqual([said, other, again, last])
    expect(lines.all()[2]!.earlier).toBe(1)
    done()
    // Words that were not heard are no such line, and leave it be.
    const lost = lines.add(take(), none, 'b')
    expect(lines.all().map((l) => l.id)).toEqual([said, other, again, last, lost])
  })

  it('what may be a cough takes the place of another such line or a sound, never of someone who surely spoke; a sound never that of it', () => {
    const lines = new UnsentLines()
    const spoke = lines.add(take(), none, 'a')
    lines.add(take(), { ...none, passing: true }, 'a')
    lines.add(take(), { ...none, unclear: true }, 'a')
    const cough = lines.add(take(), { ...none, unclear: true }, 'a')
    expect(lines.all().map((l) => l.id)).toEqual([spoke, cough])
    expect(lines.all()[1]!.earlier).toBe(2)
    const door = lines.add(take(), { ...none, passing: true }, 'a')
    expect(lines.all().map((l) => l.id)).toEqual([spoke, cough, door])
    lines.spoke('a')
    expect(lines.all().map((l) => l.id)).toEqual([spoke, cough])
  })

  it('with no room left a sound gets no line, and one being heard again is never dropped', () => {
    const lines = new UnsentLines()
    const ids = [lines.add(take(), words('one'), 'a'), lines.add(take(), none, 'a'), lines.add(take(), words('three'), 'a')]
    const door = lines.add(take(), { ...none, passing: true }, 'a')
    lines.add(take(), { ...none, unclear: true }, 'a')
    expect(lines.all().map((l) => l.id)).toEqual(ids)
    expect(lines.takeOf(door)).toBeUndefined()
    for (const id of ids) lines.hearing(id)
    const four = lines.add(take(), words('four'), 'a')
    expect(lines.all().map((l) => l.id)).toEqual([...ids, four])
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

  it('a line that made room is counted on the one that came, so the first of many failed sentences is not lost without a word', () => {
    const lines = new UnsentLines()
    for (const note of ['one', 'two', 'three']) lines.add(take(), { note, words: null }, 'a')
    expect(lines.all().every((l) => !l.earlier)).toBe(true)
    lines.add(take(), { note: 'Four.', words: null }, 'a')
    expect(lines.all().map((l) => l.note)).toEqual(['two', 'three', 'Four.'])
    expect(lineWords(lines.all().at(-1)!)).toBe('Four. 1 earlier one is in Settings, under Recent recordings.')
    // The count goes on when the line that holds it makes room too, and stays when it says something else.
    for (const note of ['five', 'six', 'seven']) lines.add(take(), { note, words: null }, 'a')
    expect(lines.all().map((l) => l.earlier)).toEqual([1, 1, 2])
    lines.reword(lines.all().at(-1)!.id, words('found'))
    expect(lines.all().at(-1)!.earlier).toBe(2)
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
