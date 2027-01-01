/**
 * The check a merge Walnut makes is held to (src/core/org/thread-merge-keeps.ts mergeLoss), on the file as the store
 * would write it: every message of his and of the node on either card stands on the kept one as its own, by its id, with
 * its words and its status, and the merge copies none. Here the merged file is spoilt one message at a time, for each
 * kind, and the check must refuse each time; a note copied under the summary, as merges made until 2026-12-25, too.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { numbered } from '../../helpers/numbered-threads.js'
import { asStored, mergeLoss } from '../../../src/core/org/thread-merge-keeps.js'
import { mergeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { seenAt } from '../../helpers/threads-in-sight.js'
import { messageStatus, status5Of, statusItemsOf, type Status5Thread } from '../../../src/core/org/thread-status5.js'
import { guardWrite } from '../../../src/core/org/organize/guards.js'
import { unmergeThread } from '../../../src/core/org/thread-unmerge.js'
import { namedFile } from '../../../src/core/org/which-message-name.js'

const NODE = 'garden-lead', BY = `task:${NODE}` as const
const T0 = Date.parse('2026-12-10T08:00:00.000Z'), NOW = T0 + 86_400_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
type Reply = { id: string; text: string; from?: string; kind: string; acted?: { at: string; how: string }; snoozed?: object }
type Head = { id?: string; text: string; replies?: Reply[] }

/** A card with a first post of the node's, two questions of his, a result he read, one he has not, and a summary no reply says. */
function card(id: string, tag: string, min: number, more: Partial<OrgThread> = {}): OrgThread {
  const n = id.slice(-2)
  return {
    id, title: `The ${tag}`, titled: true, state: 'answered', createdAt: at(min), updatedAt: at(min + 9), by: BY,
    opener: { text: `The ${tag} came up in a letter.`, at: at(min), from: 'task', by: BY },
    messages: [
      { id: `tm-0000000000${n}`, at: at(min + 1), text: `Is the ${tag} dry?`, via: 'chat', readAt: at(min + 3), answer: { text: `The ${tag} is dry.`, at: at(min + 2) } },
      { id: `tm-0000000001${n}`, at: at(min + 4), text: `And is the ${tag} painted?`, via: 'chat', answer: { text: `The ${tag} has one coat of paint.`, at: at(min + 5) } },
    ],
    ...more,
  } as unknown as OrgThread
}
const FROM = 'th-0000000000a1', INTO = 'th-0000000000b2'
/** The two cards as stored; each summary was written by an older build, so no reply says it. */
function pair(more: Partial<OrgThread> = {}): ThreadsFile {
  const file = numbered({ version: 1, taskId: NODE, threads: [card(FROM, 'shed', 0), card(INTO, 'fence', 20, more)] } as ThreadsFile, at(60))
  const summary = (t: OrgThread, words: string, when: string) => ({ ...t, reply: words, replyAt: when, reply_by: BY })
  return { ...file, threads: [summary(file.threads[0]!, 'The shed waits for a second coat.', at(30)), more.state === 'needs' ? file.threads[1]! : summary(file.threads[1]!, 'The fence waits for its gate.', at(31))] }
}
const DECISION = { state: 'needs', needsAt: at(40), ask: 'Which gate?', reply: 'Two gates fit the fence.', replyAt: at(40), options: [{ id: 'o1', label: 'Oak' }, { id: 'o2', label: 'Larch' }] } as unknown as Partial<OrgThread>
/** His own merge: a node's never puts his words on a card that waits on his decision (joinRefusal). */
function merged(file: ThreadsFile): OrgThread {
  return asStored(file, mergeThreads(file, FROM, INTO, 'human', at(70), { carry: true }).file, NOW).threads.find((t) => t.id === INTO)!
}
const heads = (t: OrgThread) => [...(t.opener ? [t.opener as unknown as Head] : []), ...(t.messages as unknown as Head[])]
const replies = (t: OrgThread) => heads(t).flatMap((h) => h.replies ?? [])
/** `t` with the reply `id` made into what `fix` says; undefined takes it away. */
const spoilt = (t: OrgThread, id: string, fix: (r: Reply) => Reply | undefined): OrgThread => {
  const each = (h: Head) => ({ ...h, replies: h.replies?.flatMap((r) => { const x = r.id === id ? fix(r) : r; return x ? [x] : [] }) })
  return { ...t, messages: t.messages.map((m) => each(m as unknown as Head)), ...(t.opener ? { opener: each(t.opener as unknown as Head) } : {}) } as unknown as OrgThread
}

for (const [name, more] of [['two answered cards', {}], ['into one that waits on his decision', DECISION]] as Array<[string, Partial<OrgThread>]>) {
  describe(`what a merge must keep: ${name}`, () => {
    const file = pair(more), [from, into] = [file.threads[0]!, file.threads[1]!], kept = merged(file)
    const loss = (t: OrgThread) => mergeLoss(from, into, t, NOW)?.what

    it('keeps everything: each message on the kept card, unread and read as before, the decision still his', () => {
      expect(mergeLoss(from, into, kept, NOW)).toBeNull()
      const words = replies(kept).map((r) => r.text)
      for (const x of ['The shed is dry.', 'The shed has one coat of paint.', 'The shed waits for a second coat.', 'The fence is dry.', 'The fence has one coat of paint.', 'The shed came up in a letter.']) expect(words.filter((w) => w === x), x).toHaveLength(1)
      const says = status5Of(kept as unknown as Status5Thread, NOW)
      expect(says.thread).toBe(more.state === 'needs' ? 'decide' : 'read')
    })

    it('refuses when any one message of the node is gone, says other words, stands only inside another, or reads otherwise', () => {
      const all = replies(kept).filter((r) => !(r as { mergeOf?: string }).mergeOf)
      expect(all.length).toBeGreaterThanOrEqual(8)
      for (const r of all) {
        expect(loss(spoilt(kept, r.id, () => undefined)), `gone: ${r.text}`).toBe('gone')
        expect(loss(spoilt(kept, r.id, (x) => ({ ...x, text: `${x.text} Again.` }))), `other words: ${r.text}`).toBe('gone')
        const other = all.find((x) => x.id !== r.id && x.kind !== 'ask')!
        expect(loss(spoilt(spoilt(kept, r.id, () => undefined), other.id, (x) => ({ ...x, text: `${x.text}\n\n**Earlier on this card:** ${r.text}` }))), `inside another: ${r.text}`).toBe('gone')
        const turned = spoilt(kept, r.id, (x) => { const { acted, ...rest } = x; return acted ? rest : { ...x, acted: { at: at(80), how: r.kind === 'ask' ? 'choice' : 'ack' } } })
        expect(loss(turned), `read otherwise: ${r.text}`).toBe('status')
      }
    })

    it('refuses when one of his own messages is gone or says other words', () => {
      for (const m of kept.messages) {
        const others = kept.messages.filter((x) => x.id !== m.id)
        // Its replies kept, on the message beside it.
        const first = { ...others[0]!, replies: [...((others[0] as unknown as Head).replies ?? []), ...((m as unknown as Head).replies ?? [])] } as unknown as OrgThread['messages'][number]
        expect(loss({ ...kept, messages: [first, ...others.slice(1)] }), m.text).toBe('gone')
        expect(loss({ ...kept, messages: kept.messages.map((x) => (x.id === m.id ? { ...x, text: 'Something else?' } : x)) }), m.text).toBe('gone')
      }
    })

    it('refuses a copy: the other card\'s words under the summary, beside it, or at the end of a message', () => {
      const note = '\n\n**Earlier on this card:** The shed waits for a second coat.'
      expect(loss({ ...kept, reply: `${kept.reply}${note}` })).toBe('copy')
      expect(loss({ ...kept, replyEarlier: 'The shed waits for a second coat.\n\nThe shed is dry.' })).toBe('copy')
      expect(loss({ ...kept, messages: kept.messages.map((m, i) => (i ? m : { ...m, answer: { ...m.answer!, text: `${m.answer!.text}${note}` } })) })).toBe('copy')
    })
  })
}

describe('the Undo of a merge takes off what the merge filed of a summary', () => {
  const file = pair(), done = asStored(file, mergeThreads(file, FROM, INTO, BY, at(70), { carry: true }).file, NOW)
  const undo = (f: ThreadsFile) => unmergeThread(f, INTO, FROM, 'human', at(90))!.file.threads
  const words = (t: OrgThread) => replies(t).map((r) => r.text)

  it('each thread holds the messages and the summary it had, no more', () => {
    expect(words(done.threads.find((t) => t.id === INTO)!)).toEqual(expect.arrayContaining(['The shed waits for a second coat.', 'The fence waits for its gate.']))
    for (const was of file.threads) {
      const now = undo(done).find((t) => t.id === was.id)!
      expect(words(now)).toEqual(words(was))
      expect([now.reply, now.replyAt, now.entriesRead]).toEqual([was.reply, was.replyAt, was.entriesRead])
    }
  })

  it('one he acknowledged on the merged thread is acknowledged on the thread it goes back to', () => {
    const pressed = { ...done, threads: done.threads.map((t) => (t.id === INTO ? replies(t).filter((r) => r.text.includes(' waits for ')).reduce((x, r) => spoilt(x, r.id, (y) => ({ ...y, acted: { at: at(80), how: 'ack' } })), t) : t)) }
    for (const was of file.threads) {
      const now = undo(pressed).find((t) => t.id === was.id)!
      expect(words(now)).toEqual(words(was))
      expect(now.entriesRead?.description).toBe(was.replyAt)
    }
    // And the rule every Undo is held to lets it go: only his own act moved a read state.
    const u = unmergeThread(pressed, INTO, FROM, 'human', at(90))!
    expect(() => guardWrite(u.noted, u.plain, { now: NOW, reshaped: new Set([FROM, INTO]), taken: new Set(u.taken) })).not.toThrow()
  })

  it('it stays where the summary says other words by then', () => {
    const later = { ...done, threads: done.threads.map((t) => (t.id === INTO ? { ...t, reply: 'The gate is hung.', replyAt: at(85) } : t)) }
    const now = undo(later).find((t) => t.id === INTO)!
    expect(now.reply).toBe('The gate is hung.')
    expect(words(now).filter((x) => x === 'The fence waits for its gate.')).toHaveLength(1)
  })
})

describe('the Undo of one merge leaves what another merge filed', () => {
  const THIRD = 'th-0000000000c3'
  /** The pair and a third card; `read`: he read every summary before, no message says any. */
  const three = (read: boolean): ThreadsFile => {
    const file = pair(), third = numbered({ version: 1, taskId: NODE, threads: [card(THIRD, 'gate', 40)] } as ThreadsFile, at(60)).threads[0]!
    const threads = [...file.threads, { ...third, tno: 9, reply: 'The gate waits for its hinge.', replyAt: at(32), reply_by: BY } as OrgThread]
    return { ...file, threads: threads.map((t) => (read ? { ...t, entriesRead: { ...t.entriesRead, description: t.replyAt } } as OrgThread : t)) }
  }
  const merge = (f: ThreadsFile, from: string, into: string, min: number) => asStored(f, mergeThreads(f, from, into, BY, at(min), { carry: true }).file, Date.parse(at(min)))
  const undo = (f: ThreadsFile, into: string, from: string, min: number) => namedFile(f, f, unmergeThread(f, into, from, 'human', at(min))!.file)
  const of = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!
  /** Every message with its id, words and act, and what the summary reads as. */
  const shape = (t: OrgThread) => ({ said: replies(t).map((r) => [r.id, r.text, r.acted]), reply: t.reply, status: statusItemsOf(t as unknown as Status5Thread).map((x) => [x.key, messageStatus(x.item, NOW)]) })

  for (const read of [false, true]) {
    it(`two merged into one card, taken back in either order: each card as it began (its summary ${read ? 'read' : 'unread'})`, () => {
      const start = three(read), both = merge(merge(start, FROM, INTO, 70), THIRD, INTO, 75)
      for (const order of [[FROM, THIRD], [THIRD, FROM]]) {
        const all = undo(undo(both, INTO, order[0]!, 80), INTO, order[1]!, 85)
        for (const id of [FROM, INTO, THIRD]) expect(shape(of(all, id)), `${order} ${id}`).toEqual(shape(of(start, id)))
      }
    })

    it(`the first merge's week over and its record out of sight, the second's Undo leaves what the first filed (summaries ${read ? 'read' : 'unread'})`, () => {
      const day = 24 * 60, one = merge(three(read), FROM, INTO, 70)
      expect(replies(of(one, INTO)).map((r) => r.text)).toContain('The shed waits for a second coat.')
      const swept = seenAt(one, at(9 * day))
      expect(swept.threads.some((t) => t.id === FROM)).toBe(false)
      const back = undo(merge(swept, THIRD, INTO, 9 * day), INTO, THIRD, 9 * day + 5)
      expect(shape(of(back, INTO))).toEqual(shape(of(swept, INTO)))
      expect(shape(of(back, THIRD))).toEqual(shape(of(swept, THIRD)))
    })
  }
})

describe('every order of merges over three and four cards, undone last one first', () => {
  const TAGS = ['shed', 'fence', 'gate', 'pond'], idOf = (k: number) => `th-0000000000d${k}`
  const shape = (t: OrgThread) => ({ said: replies(t).map((r) => [r.id, r.text, r.acted]), reply: t.reply, state: t.state, status: statusItemsOf(t as unknown as Status5Thread).map((x) => [x.key, messageStatus(x.item, NOW)]) })
  const live = (f: ThreadsFile) => f.threads.filter((t) => !t.mergedInto)
  const shapes = (f: ThreadsFile) => Object.fromEntries(live(f).map((t) => [t.id, shape(t)]))
  /** `size` cards as stored, each with a summary no message says; `read(k)`: he has read that of card k. */
  const cards = (size: number, read: (k: number) => boolean): ThreadsFile => {
    const file = numbered({ version: 1, taskId: NODE, threads: TAGS.slice(0, size).map((tag, k) => card(idOf(k), tag, k * 10)) } as ThreadsFile, at(60))
    return { ...file, threads: file.threads.map((t, k) => ({ ...t, reply: `The ${TAGS[k]} waits for its turn.`, replyAt: at(61 + k), reply_by: BY, ...(read(k) ? { entriesRead: { ...t.entriesRead, description: at(61 + k) } } : {}) }) as OrgThread) }
  }

  /** An Undo as the store writes it. */
  const undone = (f: ThreadsFile, into: string, from: string, min: number) => namedFile(f, f, unmergeThread(f, into, from, 'human', at(min))!.file)
  /** Every way to merge on from `f`; each merge is undone and must give back `f` before its caller undoes its own. Answers how many it undid. */
  function walk(f: ThreadsFile, min: number, story: string): number {
    const was = shapes(f)
    let n = 0
    for (const from of live(f)) for (const into of live(f)) {
      if (from === into) continue
      const step = `${story} ${from.id} into ${into.id};`
      const merged = asStored(f, mergeThreads(f, from.id, into.id, BY, at(min), { carry: true }).file, Date.parse(at(min)))
      expect(mergeLoss(from, into, merged.threads.find((t) => t.id === into.id)!, NOW), step).toBeNull()
      n += 1 + walk(merged, min + 1, step)
      const back = undone(merged, into.id, from.id, min + 10)
      expect(shapes(back), step).toEqual(was)
      // And every merge under it, on the file the Undo left, one after the other.
      for (let g = back, left = min - 1; left >= 70; left--) {
        const last = g.threads.filter((t) => t.mergedInto).sort((a, b) => b.mergedInto!.at.localeCompare(a.mergedInto!.at))[0]!
        g = undone(g, last.mergedInto!.id, last.id, min + 20 - left + 70)
        if (left === 70) expect(shapes(g), `${step} all undone`).toEqual(began)
      }
    }
    return n
  }
  let began: ReturnType<typeof shapes> = {}

  for (const [size, merges] of [[3, 6 + 6 * 2], [4, 12 + 12 * 6 + 12 * 6 * 2]] as const) {
    for (const [name, read] of [['unread', () => false], ['read', () => true], ['every other one read', (k: number) => k % 2 === 0]] as Array<[string, (k: number) => boolean]>) {
      it(`${size} cards, their summaries ${name}: each Undo gives back the cards as they stood before that merge`, () => {
        const start = cards(size, read)
        began = shapes(start)
        expect(walk(start, 70, '')).toBe(merges)
      })
    }
  }
})
