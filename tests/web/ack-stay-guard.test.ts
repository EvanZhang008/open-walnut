/**
 * Guard: every surface that plays the close motion is classed by what it does under the experiment
 * threads_ack_stays (web/src/components/org/useAckStay.tsx), read from the source of the web with its
 * comments left out (tests/helpers/source-literals.ts):
 *  - every file that runs the motion on a root it draws cards in (`useLeaveMotion(`) is in SURFACES:
 *    a list keeps the cards he acknowledges in place, greyed (it calls useAckStay and draws its tree
 *    through its provide), a surface of one card at a time keeps today's close (it calls neither);
 *  - every file that draws a card's row (the card's test id, as a string of the source) is in
 *    CARD_KINDS: one with a control that takes the card away (useLeaveCard) greys in place (its row
 *    spreads ackStayAttrs and draws AckStayLabel), one with none never does;
 *  - a group's count is drawn in one place, ThreadGroupHead.tsx GroupCount, which counts the greyed
 *    cards out at once; every file that draws a head is in HEADS and passes the cards it counts.
 *  - every file whose code writes his read of answers (`ack_answers`) or draws a row with its own
 *    Acknowledge inside a card (`data-ack-id=`) is in PARTS: a part that leaves a card he still reads
 *    after his own press (a box, an entry, a holding row) greys in place (its row is a BoxStayRow or
 *    spreads useBoxStay's attrs, and draws its label), anything else says why it moves nothing.
 * A new surface, card kind, head or self-leaving part fails here until it is classed.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments, blankLiterals, sourceLiterals } from '../helpers/source-literals'

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p.split(path.sep).join('/'))
  }
  return out.sort()
}
const FILES = walk('web/src')
const codeOf = (f: string) => blankComments(fs.readFileSync(f, 'utf8'))
/** Every string of the source, as its value (JSX attributes included). */
const stringsOf = (f: string): string[] => sourceLiterals(codeOf(f)).filter((l) => l.quote !== '/').map((l) => l.value)

const SURFACES: Record<string, { kind: 'list' | 'one card'; why: string; via?: string }> = {
  'web/src/components/org/OrgThreads.tsx': { kind: 'list', why: 'the Threads lists (beside a chat, Threads only, the org rail): his Acknowledge greys the card in place, one timer per list' },
  // 2026-12-07 (leavestay): one leave rule for every surface that draws thread cards, the card above a chat too.
  'web/src/components/org/TopThread.tsx': { kind: 'list', via: 'web/src/components/actions/SessionActionStrip.tsx', why: 'the card above a chat: greyed in place through the stay its strip (SessionTop) keeps, then the next card takes its place' },
  'web/src/components/org/ThreadAskCard.tsx': { kind: 'one card', why: 'a task row\'s card shows that row\'s one held ask: the row\'s card leaves as before' },
}
const CARD_KINDS: Record<string, { greys: boolean; why: string }> = {
  'web/src/components/org/OrgThreads.tsx': { greys: true, why: 'ThreadCard, the node\'s own card, with Acknowledge' },
  'web/src/components/org/PoppedThreadCard.tsx': { greys: true, why: 'a thread of a task below, with Acknowledge on what it carries' },
  'web/src/components/org/MergedThreadRow.tsx': { greys: false, why: 'a merged record: nothing to acknowledge' },
  'web/src/components/org/thread-fold.tsx': { greys: false, why: 'a folded card\'s line: its card is opened before it is acknowledged' },
}
/** The one file that draws a group's count: ThreadGroupHead.tsx GroupCount, which counts the greyed cards out. */
const COUNT_HOME = 'web/src/components/org/ThreadGroupHead.tsx'
/** Every file that draws a group head, with what its head counts (each passes its cards). */
const HEADS: Record<string, string> = {
  'web/src/components/org/OrgThreadsByState.tsx': 'a state group, folding or a plain heading',
  'web/src/components/org/OrgThreadsWatching.tsx': 'Watching: copies of cards, each greyed with its own card',
  'web/src/components/org/ThreadTriageGroup.tsx': 'Pending triage: its thread cards; the messages waiting there have no Acknowledge',
}

/** The opening tag of each `<Name` in `code`, braces and arrows inside its attributes skipped. */
function openingTags(code: string, name: string): string[] {
  const out: string[] = []
  const re = new RegExp(`<${name}\\b`, 'g')
  for (let m = re.exec(code); m; m = re.exec(code)) {
    let depth = 0
    let i = m.index + 1
    for (; i < code.length; i++) {
      const c = code[i]
      if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0) break
    }
    out.push(code.slice(m.index, i + 1))
  }
  return out
}

describe('what each surface of the close motion does when he acknowledges a card', () => {
  const surfaces = FILES.filter((f) => /(?<!function )\buseLeaveMotion\(\s*\w/.test(codeOf(f)))
  it('every one is classed', () => {
    expect(surfaces.length).toBeGreaterThan(2)
    for (const f of surfaces) expect(SURFACES[f], `${f} runs the close motion: class it in SURFACES`).toBeTruthy()
    for (const f of Object.keys(SURFACES)) expect(surfaces, `${f} no longer runs the close motion`).toContain(f)
  })
  it('a list greys in place, a surface of one card keeps today\'s close', () => {
    for (const [f, s] of Object.entries(SURFACES)) {
      const calls = codeOf(s.via ?? f)
      const greys = /\buseAckStay\(/.test(calls) && /\bprovide\(/.test(calls)
      expect(greys, `${f}: ${s.why}`).toBe(s.kind === 'list')
    }
  })
})

describe('every kind of card in a list', () => {
  const kinds = FILES.filter((f) => stringsOf(f).includes('org-thread') && /\bdata-thread-id=/.test(codeOf(f)))
  it('is classed', () => {
    for (const f of kinds) expect(CARD_KINDS[f], `${f} draws a card's row: class it in CARD_KINDS`).toBeTruthy()
    for (const f of Object.keys(CARD_KINDS)) expect(kinds, `${f} no longer draws a card's row`).toContain(f)
  })
  it('greys in place when it has a control that takes it away, never otherwise', () => {
    for (const [f, k] of Object.entries(CARD_KINDS)) {
      const calls = codeOf(f)
      expect(/\buseLeaveCard\(/.test(calls), `${f}: ${k.why}`).toBe(k.greys)
      // Its grey and its label, read from the whole set or for this card alone (ack-stay-store.tsx useAckStayAttrs, CardStayLabel).
      expect(/\.\.\.ackStayAttrs\(|\buseAckStayAttrs\(/.test(calls) && /<(Ack|Card)StayLabel\b/.test(calls), `${f}: ${k.why}`).toBe(k.greys)
    }
  })
})

describe('every group count', () => {
  it('is drawn in one place, GroupCount, which counts the greyed cards out', () => {
    const counts = FILES.filter((f) => stringsOf(f).includes('org-thread-group-count'))
    expect(counts, 'a group\'s count is drawn only by ThreadGroupHead.tsx GroupCount').toEqual([COUNT_HOME])
    const home = codeOf(COUNT_HOME)
    expect(/\bstayedIn\(/.test(home) && /\bAckStayContext\b/.test(home), 'GroupCount leaves the greyed cards out').toBe(true)
  })
  it('every head is classed and passes the cards it counts', () => {
    const heads = FILES.filter((f) => f !== COUNT_HOME && /<(ThreadGroupHead|GroupCount)\b/.test(codeOf(f)))
    expect(heads.sort()).toEqual(Object.keys(HEADS).sort())
    for (const f of heads) {
      const tags = [...openingTags(codeOf(f), 'ThreadGroupHead'), ...openingTags(codeOf(f), 'GroupCount')]
      expect(tags.length).toBeGreaterThan(0)
      for (const t of tags) expect(/\scards=\{/.test(t), `${f}: ${HEADS[f]}; it passes cards= so a greyed card leaves its count at once: ${t.slice(0, 80)}`).toBe(true)
    }
  })
})

/**
 * What leaves a card he still reads after his own press, enumerated from the source: each file that
 * writes `ack_answers` or draws a row with its own Acknowledge (`data-ack-id=`), by what it is.
 * 'greys': it draws such rows, and each greys in place (BoxStayRow, or useBoxStay's attrs and label).
 * `uses`: how many times its code names `ack_answers` (or `ack_answer`), comments and strings left
 * out: one more (a new write of his read) fails here until it is classed again.
 */
const PARTS: Record<string, { kind: 'greys' | 'moves nothing'; uses: number; why: string }> = {
  'web/src/components/org/thread-card-boxes.tsx': { kind: 'greys', uses: 1, why: 'a box\'s own Acknowledge (two unread answers on one card)' },
  'web/src/components/org/thread-box-seen.ts': { kind: 'moves nothing', uses: 1, why: 'holding words seen on his screen: a quiet write, no press of his (useAckStay update: quiet)' },
  'web/src/components/org/RequestCard.tsx': { kind: 'greys', uses: 1, why: 'one Request\'s own Acknowledge (threads_request_response): it reads every Response on that card he had not read, and the card greys in place' },
  'web/src/components/org/thread-light-foot.tsx': { kind: 'moves nothing', uses: 1, why: 'the lighter card\'s "Acknowledge all n" (threads_light_card): each answer greys in place, and Undo comes in the key\'s own seat' },
  'web/src/components/org/thread-light-answer.tsx': { kind: 'moves nothing', uses: 1, why: 'one answer of the lighter card (threads_light_card): Undo comes in the seat of its Acknowledge, the row as tall and as wide before as after' },
  'web/src/components/org/EachResponse.tsx': { kind: 'moves nothing', uses: 1, why: 'one message of a Request (threads_request_response): its own Acknowledge reads it alone, and the row keeps its height as the key gives way to the word and its Undo (useBoxStay\'s label)' },
  'web/src/components/org/OrgThreads.tsx': { kind: 'moves nothing', uses: 1, why: 'ThreadCard\'s key with threads_ack_every_card (everyCardAckSeen): the unread words a card without boxes draws with no key of their own, read in one press through the list\'s stay (the card greys whole when it leaves its group, else the rows of thread-reply-entries.tsx grey); it draws no row of its own' },
  'web/src/components/org/ThreadCompactBox.tsx': { kind: 'greys', uses: 2, why: 'several unread replies drawn as one box (threads_compact): its own "Acknowledge n replies" reads exactly its replies through the card\'s leave path, and it asks what the card\'s own key reads so the two never say the same words; the box greys in place by its newest reply\'s stay' },
  'web/src/components/org/CardAckAll.tsx': { kind: 'moves nothing', uses: 1, why: 'the card\'s one key, its patch with every unread message of the boxes it reads named (2026-12-26), handed to its caller; and the card\'s "Acknowledge n replies" beside an open decision (ackEachBox, threads_keys_below): it sends that patch as it is, as a press on boxes, so each message greys in its own row (thread-card-boxes.tsx) and the decision stays' },
  'web/src/components/org/thread-reply-entries.tsx': { kind: 'greys', uses: 2, why: 'the card without boxes: an entry\'s own Acknowledge, a holding row\'s Acknowledge' },
  'web/src/components/org/thread-card-ack.ts': { kind: 'moves nothing', uses: 9, why: 'the one builder of the card\'s read (ackAnswersPatch, and its four calls there, and bothReads: two reads of one card while both writes are out, drawn as one by useOrgThreads.ts, four names) behind the card\'s own Acknowledge (cardAckPatch, drawn by OrgThreads.tsx ThreadCard; one answer, or all of them) and the boxed card\'s "Acknowledge n replies" (boxesAckAll, CardAckAll.tsx; no box option: the card greys whole): when it takes the card it greys whole; when the card stays (a question on holding words) its entries grey as rows of thread-reply-entries.tsx' },
  'web/src/components/org/useAckStay.tsx': { kind: 'moves nothing', uses: 6, why: 'the stay itself: it reads the patch, and judges it with the boxes still greyed on the card (no write); a box\'s Follow up (threads_box_input) judged the same way; the boxes a press named, to find the server\'s record of it for its Undo' },
  'web/src/components/org/thread-left.ts': { kind: 'moves nothing', uses: 2, why: 'which patch takes the card (patchLeaves), pure' },
  'web/src/components/org/useOrgThreads.ts': { kind: 'moves nothing', uses: 4, why: 'the store\'s answer of the server, drawn under the stay (his press that closed the card shows the server\'s record of it); a box\'s own press asks to be told what was skipped (ack_skip_stale), and takes the card only once nothing it named was skipped' },
  'web/src/components/org/kept-press.ts': { kind: 'moves nothing', uses: 1, why: 'a kept Acknowledge the server took late: how many reads it named, to tell whether any of them was saved' },
  'web/src/components/org/thread-write-failure.tsx': { kind: 'moves nothing', uses: 2, why: 'which control a refused press was (its caller says the box), to say why there' },
  'web/src/components/org/thread-drawn-now.ts': { kind: 'moves nothing', uses: 4, why: 'the store\'s own prediction of the read (moved out of useOrgThreads.ts), drawn under the stay' },
  'web/src/components/org/useLeaveCard.ts': { kind: 'moves nothing', uses: 6, why: 'tells the close motion the press was his (a box\'s Follow up too, threads_box_input), and when the server took it or read nothing of it; the stay decides what stays' },
  'web/src/components/org/leave-motion-names.ts': { kind: 'moves nothing', uses: 0, why: 'the close motion reads the rows it plays (its names, moved out of leave-motion-parts.ts)' },
  'web/src/api/org-threads.ts': { kind: 'moves nothing', uses: 6, why: 'the patch\'s type and its write, which sends a message named by itself as ack_replies (namingReplies)' },
  'web/src/components/sessions/chat-thread-card.tsx': { kind: 'moves nothing', uses: 2, why: 'a card drawn inside a chat reply (threads_chat_cards): its Acknowledge and the words of a refused one name the patch; the reply row never leaves the chat, and it greys in place by the chat\'s own record of the press (chat-thread-card-model.ts chatPresses)' },
}

/** `code` with its strings, templates and patterns blanked too: what is left is the code alone. */
function codeAlone(code: string): string {
  return blankLiterals(code)
}

/** The opening tag around each `data-ack-id=` in `code`. */
function tagsWithAckId(code: string): string[] {
  const out: string[] = []
  for (let i = code.indexOf('data-ack-id='); i >= 0; i = code.indexOf('data-ack-id=', i + 1)) {
    const start = code.lastIndexOf('<', i)
    const name = /^<([A-Za-z]\w*)/.exec(code.slice(start))?.[1]
    if (name) out.push(...openingTags(code.slice(start), name).slice(0, 1))
  }
  return out
}

describe('every part that leaves a card he still reads after his own press', () => {
  // A patch of his read is named by its field or by its one builder (thread-card-ack.ts ackAnswersPatch).
  const named = (f: string): number => (codeAlone(codeOf(f)).match(/\back_answers?\b|\backAnswersPatch\(/g) ?? []).length
  const parts = FILES.filter((f) => named(f) > 0 || /data-ack-id=/.test(codeOf(f)))
  it('is classed', () => {
    for (const f of parts) expect(PARTS[f], `${f} writes his read of answers or draws a row with its own Acknowledge: class it in PARTS`).toBeTruthy()
    for (const f of Object.keys(PARTS)) expect(parts, `${f} no longer does`).toContain(f)
  })
  it('names his read of answers only where it is counted: one more write is classed again', () => {
    const seen = Object.fromEntries(Object.keys(PARTS).map((f) => [f, named(f)]))
    expect(seen, 'a file names his read of answers more (or less) often than PARTS counts: class the new write').toEqual(Object.fromEntries(Object.entries(PARTS).map(([f, k]) => [f, k.uses])))
  })
  it('greys in place: every row with its own Acknowledge is a BoxStayRow or spreads useBoxStay\'s attrs', () => {
    for (const [f, k] of Object.entries(PARTS)) {
      if (k.kind !== 'greys') continue
      const code = codeOf(f)
      // A Request folded to its one line has no Acknowledge: nothing on it greys (RequestCard.tsx RequestRow).
      const tags = tagsWithAckId(code).filter((t) => !/\sdata-folded=""/.test(t))
      expect(tags.length, `${f} draws rows with their own Acknowledge`).toBeGreaterThan(0)
      for (const t of tags) expect(/^<BoxStayRow\b/.test(t) || /\.\.\.stay\.attrs\b/.test(t), `${f}: ${t.slice(0, 90)}`).toBe(true)
      expect(/\buseBoxStay\(/.test(code), `${f} reads the greyed boxes`).toBe(true)
      expect(/\{((stay\.on|acked) && )?stay\.label\}|\? stay\.label : null/.test(code), `${f} draws "Acknowledged" on a greyed row`).toBe(true)
    }
  })
})

