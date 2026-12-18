/**
 * Class guard (src/core/org/card-full.ts): every write through which a session's words, or Walnut's
 * filing of them, can put a summary in his sight runs the read of the card it wrote. Found from the
 * source by what a write does, not by a marker: each call of the store's thread writes
 * (patchThread, openNodeThread, openNodeThreadChecks, writeThreadsFor, writeOwnThreads, setThreadAnswers) whose patch,
 * input or mutation can set a summary (`reply`) or the answered state, or is a variable that can.
 * Each is named below: read (a read site of its own in the same top-level declaration, a helper's
 * definition never counting as one), or why it puts no session summary in his sight.
 * A new one fails here until it is read or says why (2026-12-02 review: a routine letter filed as an
 * answered card, and a decision line's `since` words, were written unread and the old guard, which
 * listed only `author: true` calls, could not see them).
 */
import { describe, expect, it } from 'vitest'
import { all, askReadSites, calls, READ, readSites, regionOf, showingWrites, src, unreadWrites } from '../../helpers/card-doors-scan.js'

describe('every write that can put a session\'s summary in his sight is read', () => {
  it('found from the source by what it writes: each is bound to a read of its own, or says why it shows him no session summary', () => {
    const READ_HERE = 'read'
    const NEEDS = 'a decision line (needs): read as a card that asks him, at the doors of card-whole.ts'
    const DOORS: Array<[string, string]> = [
      ['core/human-inbox/letter-to-thread.ts: openNodeThread({ title: subject, text: str(input.markdown) || str(input.tex)', READ_HERE],
      ['core/human-inbox/letter-to-thread.ts: patchThread({ reply, ...(hit.state === \'needs\' ? { decision: \'same\' as c)', READ_HERE],
      ['core/org/card-line-below.ts: patchThread(patch)', 'threads_explicit_open: a lead\'s line on a thread of a task below, never while it waits on him; its TL;DR checked (thread-tldr-check.ts); no card-full read, which goes with threads_card_full'],
      ['core/org/reply-card-decision.ts: openNodeThread(input)', NEEDS],
      ['core/org/reply-card-decision.ts: openNodeThreadChecks(input)', NEEDS],
      ['core/org/reply-card-decision.ts: patchThread(patch)', NEEDS],
      ['core/org/reply-card-decision.ts: patchThread({ close: \'acked\', user_words: card.words, ...(card.summary?.)', 'closes the card on his own words: out of his sight'],
      ['core/org/reply-card-decision.ts: patchThread({ state: \'answered\', reply: card.since ?? \'\' })', READ_HERE],
      ['core/org/thread-answered-check.ts: writeThreadsFor((cur) => ...)', 'Walnut files the chat reply he read in the chat under his message (by agent): no summary of the session\'s'],
      // 2026-12-02 review round 2: the session's chat reply kept as the answer under his message, the same class as thread-answered-check.
      ['core/org/thread-answers.ts: setThreadAnswers(found)', 'Walnut keeps the chat reply he read in the chat as the answer under his message: no summary of the session\'s'],
      ['core/org/thread-handed-settle.ts: setThreadAnswers(fills)', 'the answer already on the card under his later message, filed again under the handed question it answers: nothing new comes into his sight'],
      ['core/org/thread-supersede.ts: patchThread({ state: \'pending\', reply: line })', 'a held card set pending with Walnut\'s own line: not answered, out of his sight'],
      ['core/sessions/status-threads.ts: writeOwnThreads((cur) => ...)', READ_HERE],
      ['web/routes/org-threads-v1.ts: openNodeThread(input)', READ_HERE],
      ['web/routes/org-threads-v1.ts: patchThread(patch)', READ_HERE],
      ['web/routes/org-threads-v1.ts: patchThread(patch)', READ_HERE],
    ]
    const found = showingWrites(all)
    expect(found.map((w) => w.key).sort(), 'a new write that can put a summary in his sight: read it (card-full.ts) or say why here').toEqual(DOORS.map(([k]) => k).sort())
    const mustRead = new Set(DOORS.filter(([, how]) => how === READ_HERE).map(([k]) => k))
    expect(unreadWrites(all, mustRead), 'no read bound to these').toEqual([])

    // Proof the guard binds each read: take out each read site of each door, one at a time, in a
    // copy of its source text, and the guard names that door.
    const files = [...new Set(found.filter((w) => mustRead.has(w.key)).map((w) => w.f))]
    const removed: string[] = []
    const seen = new Set<string>()
    for (const f of files) {
      const s = src(f)
      for (const w of found.filter((x) => x.f === f && mustRead.has(x.key))) {
        const r = regionOf(s, w.at)
        if (seen.has(`${f}@${r.start}`)) continue
        seen.add(`${f}@${r.start}`)
        const region = s.slice(r.start, r.end)
        // Every call of a read (inside a helper's definition too) and every call of a read helper.
        const helpers = [...region.matchAll(/const (\w+) = (?:async )?\([^)]*\)(?:: [^=]+)? => /g)].map((m) => m[1]!)
          .filter((h) => readSites(region) > readSites(region.replace(new RegExp(`\\b${h}\\(`, 'g'), 'removedRead(')))
        const sites = [...region.matchAll(/\b(\w+)\(/g)].filter((m) => READ.test(`${m[1]}(`) || helpers.includes(m[1]!))
        for (const m of sites) {
          const at = r.start + m.index!
          const mutated = s.slice(0, at) + 'removedRead' + s.slice(at + m[1]!.length)
          const unread = unreadWrites(all.map((a) => (a.f === f ? { f, s: mutated } : a)), mustRead)
          expect(unread.filter((k) => k.startsWith(`${f}: `)), `${f}: the read at ${m[1]}( taken out`).not.toEqual([])
          removed.push(`${f}: ${m[1]}`)
        }
      }
    }
    // Each read site of each door was taken out once, and each time the guard named its door.
    expect(removed.sort()).toEqual([
      'core/human-inbox/letter-to-thread.ts: done', 'core/human-inbox/letter-to-thread.ts: done', 'core/human-inbox/letter-to-thread.ts: opCardRead',
      'core/org/reply-card-decision.ts: readThreadLater',
      'core/sessions/status-threads.ts: readLinesLater',
      'web/routes/org-threads-v1.ts: cardRead', 'web/routes/org-threads-v1.ts: cardRead', 'web/routes/org-threads-v1.ts: opCardRead', 'web/routes/org-threads-v1.ts: opCardRead',
    ])
  })

  it('status lines and card lines: their one write hands the threads it changed to the read', () => {
    const writers = all.filter(({ f, s }) => f !== 'core/org/threads-store.ts' && calls(s, /(?<!function )\bwriteOwnThreads\(/g).length).map((a) => a.f)
    expect(writers, 'a new writer of status or card lines: hand what it changed to readLinesLater').toEqual(['core/sessions/status-threads.ts'])
    const st = src('core/sessions/status-threads.ts')
    const body = st.slice(st.indexOf('export async function applyThreadLines('), st.indexOf('\n}\n', st.indexOf('export async function applyThreadLines(')))
    expect(body).toMatch(/const changed = await writeOwnThreads\(taskId, \(cur\) => \{\s*before = cur;/)
    // Of what it changed, what its own lines wrote or opened (2026-12-04: a close the card refused, back in sight on old words, was read).
    expect(body).toMatch(/planned = p\.writes;/)
    expect(body).toMatch(/readLinesLater\(\{ taskId, \.\.\.\(sid \? \{ sessionId: sid \} : \{\}\), before, changed: full\.linesToRead\(changed, planned, had\), door: from \? 'card_line' : 'status_line' \}\)/)
    // Both doors write through it: a reply's card lines and the status question's answer.
    const callers = all.filter(({ f, s }) => f !== 'core/sessions/status-threads.ts' && calls(s, /\bapplyThreadLines\(/g).length).map((a) => a.f).sort()
    expect(callers).toEqual(['core/org/reply-card.ts', 'core/sessions/status-question.ts'])
  })

  it('a line\'s summary is cut at 240 only through the switch\'s own length (lineSummaryMax), never by a bare cap', () => {
    // Each use of the 240 cap, by file: a new one cuts a summary without a word (2026-12-02).
    const uses = all.flatMap(({ f, s }) => [...s.matchAll(/^.*\bPROGRESS_MAX\b.*$/gm)].map((m) => ({ f, line: m[0].trim() })))
      .filter((u) => /[(=]/.test(u.line) && !u.line.startsWith('export const PROGRESS_MAX'))
      .map((u) => `${u.f}: ${u.line}`)
    expect(uses.sort()).toEqual([
      'core/org/reply-card.ts: const progress = part ? part.progress ?? \'\' : c.summary ? cut(c.summary, max ?? PROGRESS_MAX) : \'\';',
      // threads_reply_is_card: a line's words through partWords (reply-part.ts), with the same length; its cut is told.
      // A part in the turn that handed his request on keeps only its latest line (thread-handed-on.ts handedThisTurn),
      // and a bare hold on a card Walnut closed is its latest line only (thread-closed-by.ts).
      'core/org/reply-card.ts: const read = replyIsCardNow() ? partWords(c, his, max ?? PROGRESS_MAX) : null;',
      'core/org/reply-card.ts: if (part?.cut) refused.push(refusal.cut(t.id, part.cut, part.part ? REPLY_PART_MAX : max ?? PROGRESS_MAX, t.id, part.part ? \'part\' : \'summary\'));',
      'core/sessions/status-threads.ts: const max = opts.max ?? PROGRESS_MAX;',
      // Not a summary: what a waiting thread waits on, on its status row.
      'core/sessions/status-threads.ts: return { ...asState(report, \'waiting\'), waiting_kind: \'outside\', waiting_on: on.slice(0, cutEnd(on, PROGRESS_MAX)) };',
    ])
    // Both doors pass it, and tell what goes over it.
    expect(src('core/org/reply-card.ts')).toMatch(/cardLines\([^\n]*await \(await import\('\.\/card-full\.js'\)\)\.lineSummaryMax\(\)(?:, x\.turn(?:, x\.newer(?:, x\.said(?:, x\.held)?)?)?)?\)/)
    expect(src('core/org/reply-card.ts')).toMatch(/if \((?:!part && )?max && c\.summary && progress\.length < c\.summary\.length\) refused\.push\(refusal\.cut\(/)
    const q = src('core/sessions/status-question.ts')
    expect(q).toMatch(/readThreadLines\(answer, threads\.refs, \{ \.\.\.\(max \? \{ max, cuts \} : \{\}\) \}\)/)
    expect(q).toMatch(/if \(max && cuts\.length\) await full\.tellLineCuts\(/)
  })

  it('the read is the stricter rule of card-full.ts on what his card shows, under the switch', () => {
    const full = src('core/org/card-full.ts')
    expect(full).toMatch(/if \(!\(await cardFullOn\(\)\)\) return \{ note: null, verdict: 'off' \}/)
    // The card before the write goes with it: only a note of words it held is read apart (splitEarlier).
    expect(full).toMatch(/const face = answeredFace\(after, input\.before \?\? null, await relatedTitles\(taskId, after\)\);/)
    // The answered rules, or with threads_ask_is_needs the same rules with the ask line (card-full-rules.ts).
    expect(full).toMatch(/judgeCardWhole\(face, taskId, now, \{ rules: FULL_ANSWERED_RULES/)
    expect(full).toMatch(/const card = cardView\(t, undefined, reply \? \{ reply: true \} : undefined\)/)
    // A card that asks him: its doors read it by the stricter rules while the switch is on.
    expect(src('core/org/card-whole.ts')).toMatch(/askReadNow\(\)[\s\S]{0,900}judgeCardWhole\(face, taskId, now, \{ handIn: key, \.\.\.\(full \?\? \{\}\) \}\)/)
  })

  it('every door that reads a card that asks him starts the reasons read beside its gap read (threads_card_reasons)', () => {
    const DOOR = 'a door: the reasons read starts beside the gap read and refuses in the same row (card-reasons.ts)'
    const ASK_READS: Record<string, string> = {
      'core/org/card-whole.ts: wholeDoorRead': DOOR,
      'core/org/card-owed.ts: readOne': 'the owed read of a card already up, in the background (card-owed.ts): no write to refuse, so no reasons read; not yet',
      'core/org/card-owed.ts: runOwedReads': 'only asks which rules the owed pass reads by: no read of a card here',
    }
    const found = askReadSites(all)
    expect(found.map((x) => x.key), 'a new read of a card that asks him: start the reasons read beside it (card-reasons.ts reasonsReadNow, reasonsAtDoor) or say why here').toEqual(Object.keys(ASK_READS).sort())
    expect(found.filter((x) => x.door).map((x) => x.key), 'a gap read counted as a door\'s hand-in is a door').toEqual(Object.entries(ASK_READS).filter(([, how]) => how === DOOR).map(([k]) => k))
    expect(found.filter((x) => x.door && !x.reasons).map((x) => x.key), 'a door that runs the ask gap read without the reasons read').toEqual([])
    // Every door of a card that asks him goes through that one function.
    const doors = all.filter(({ f, s }) => f !== 'core/org/card-whole.ts' && calls(s, /(?<!function )\bcardNotWholeRefusal\(/g).length).map((a) => a.f).sort()
    expect(doors).toEqual(['core/boards/choice-same-ask.ts', 'core/human-inbox/user-kind-letter.ts', 'core/org/threads-store.ts', 'core/sessions/report-set.ts'])
    // Proof the guard sees each piece: taken out of a copy, the door is named.
    const whole = src('core/org/card-whole.ts')
    for (const piece of ['reasonsReadNow(', 'reasonsAtDoor(']) {
      const mutated = all.map((a) => (a.f === 'core/org/card-whole.ts' ? { f: a.f, s: whole.replace(piece, 'removedRead(') } : a))
      expect(askReadSites(mutated).filter((x) => x.door && !x.reasons).map((x) => x.key), piece).toEqual(['core/org/card-whole.ts: wholeDoorRead'])
    }
    // A new door that counts a hand-in elsewhere is found, with or without askReadNow.
    const extra = { f: 'core/org/new-door.ts', s: 'export async function newDoor(face, taskId, key) {\n  return judgeCardWhole(face, taskId, Date.now(), { handIn: key });\n}\n' }
    expect(askReadSites([...all, extra]).filter((x) => x.door && !x.reasons).map((x) => x.key)).toEqual(['core/org/new-door.ts: newDoor'])
    // Its verdict counts only after a WHOLE gap read: a MISSING refuses for the gap alone.
    expect(whole).toMatch(/if \(reasons && j\.verdict !== 'whole'\) rs!\.reasonsUnused\(reasons\);\n\s*if \(j\.verdict === 'missing'\) return \{ refusal: notWholeRefusal\([^\n]*\n[\s\S]{0,200}if \(j\.verdict === 'whole'\) \{\s*const r = reasons \? await rs!\.reasonsAtDoor\(reasons, now\) : null;/)
  })
})
