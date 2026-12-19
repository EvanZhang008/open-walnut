/**
 * A card he reads carries its full context (2026-12-01, the user, three complaints in fifteen
 * minutes, one class): a card that waited on his decision gave the draft it asked him to send only
 * as a path, and its people only as raw chat ids; an answered card said "2 still wait for approval"
 * with no word of which 2; a third called him "he" beside a colleague and a sub-agent and pointed at
 * "that side" and "1, 2, 3". He relies on the card alone to decide.
 *
 * So, while the experiment threads_card_full is on, every card that comes into his sight is read the
 * way he reads it, alone, by the same fast-model call card-whole.ts makes (its deadline, cache,
 * shared in-flight read; no model, a timeout or a test run lets the card through, logged), with a
 * stricter rule: does the card say what each thing it names IS?
 *   a) a card that asks him: its four doors (card-whole.ts) read it with FULL_ASK_RULES;
 *   b) an answered card: a session's own write that puts a summary in his sight (answered now, or a
 *      new summary on an answered card) is MADE as given (a stale card is worse than a thin one), then
 *      read with FULL_ANSWERED_RULES on what the card shows (answeredFace). What it leaves unsaid is
 *      told to the session, in the model's words: in the call's own answer (thread_update,
 *      thread_create), or for card lines and status lines, which are read after the turn's end, on
 *      the session's next message and its next status question's row (reply-card-told.ts). Told once
 *      per card and wording; after TELL_MAX tellings on one card it goes quiet, by the card.
 *   c) while threads_ask_is_needs is on too (2026-12-06, round 13: cards that asked him outside his Needs you), an
 *      answered card b) reads gets one more read of its own (card-ask.ts readAsk), started beside the gap read
 *      and never waited on past it: whether its own words ask him to decide or give something its work waits on.
 *      An ask it finds is told the same way, with the two ways out (askNote); one found after the gap read's
 *      result rides the session's next message. The gap read is the same with this switch on or off.
 * Never Walnut's own writes, never a hidden state. Off: no read and no telling, today's rules byte for byte.
 * The rules: card-full-rules.ts. Doors: tests/core/org/card-full-doors.test.ts, tests/core/org/card-ask-doors.test.ts.
 */
import { log } from '../../logging/index.js';
import { askIsNeedsOn, cardFullOn } from './card-full-switch.js';
import { cardFaceText, cardKey, judgeCardWhole, wholeSig, withExtras, type CardFace, type WholeJudgement } from './card-whole.js';
import { FULL_ANSWERED_RULES, FULL_ASK_RULES, FULL_MAX_TOKENS } from './card-full-rules.js';
import { askGap, askNote, readAsk, type AskRead } from './card-ask.js';
import { cardView, hasThreadNews, hasUnreadReply } from './thread-view.js';
import { hisRowsOnCard, movedFromWords, relatedTitles, type RelatedTitles } from './card-face.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import { cardWordsOf } from './thread-one-matter.js';
import { splitEarlier } from './thread-reply-view.js';
import { keepFullTold, sameGap, TOLD_WINDOW_MS } from './card-full-told.js';
import { ANSWERED_VOTES, outOfScopeOnAnswered } from './card-full-confirm.js';
import { THREAD_REPLY_MAX, type OrgThread, type ThreadPatch, type ThreadsFile } from './threads-model.js';
import { trackInFlight } from '../../utils/in-flight.js';

/** The experiment threads_card_full (card-full-switch.ts holds it, light enough for the ops). */
export { askIsNeedsOn, cardFullOn, summaryLengthHint } from './card-full-switch.js';
/** The rules the read gives the model (card-full-rules.ts). */
export { FULL_ANSWERED_RULES, FULL_ASK_RULES, FULL_MAX_TOKENS } from './card-full-rules.js';
/** The ask read's note builders (card-ask.ts). */
export { askGap, askNote } from './card-ask.js';

/** How a card that asks him is read: the stricter rules while threads_card_full is on, else null (today's). */
export async function askReadNow(): Promise<{ rules: string; maxTokens: number; confirm: true } | null> {
  return (await cardFullOn()) ? { rules: FULL_ASK_RULES, maxTokens: FULL_MAX_TOKENS, confirm: true } : null;
}

/**
 * How long a card line's or a status line's summary may be: while the switch is on, the store's own
 * cap (a line is hidden text, its length costs him nothing; 2026-12-02 a rewritten card was cut at
 * 240 characters mid-sentence, without a word), and what goes over it is told (reply-card-told.ts
 * refusal.cut). Off: undefined, today's cut at 240 characters.
 */
export async function lineSummaryMax(): Promise<number | undefined> {
  return (await cardFullOn()) ? THREAD_REPLY_MAX : undefined;
}

/** What status lines lost to that cap, told to the session that wrote them (its next message, its next question's row). */
export async function tellLineCuts(input: { taskId: string; sessionId: string; cuts: ReadonlyArray<{ name: string; thread?: string; length: number }>; max: number }): Promise<void> {
  const { refusal, tellRefusals } = await import('./reply-card-told.js');
  log.task.info('card full: status line summaries cut', { taskId: input.taskId, sessionId: input.sessionId, cuts: input.cuts.map((c) => ({ thread: c.thread, length: c.length })) });
  await tellRefusals({ taskId: input.taskId, sessionId: input.sessionId, refusals: input.cuts.map((c) => refusal.cut(c.name, c.length, input.max, c.thread)), turnEnd: new Date().toISOString() });
}

/**
 * An answered card as he reads it, from the one function his card is drawn by (thread-view.ts
 * cardView): its title, its summary (the node's, or Walnut's line from its newest answer) and the
 * answers he has not reacted to that the summary does not cover. The earlier note a write left under
 * the summary is its own part, read as older words (2026-12-02: every gap read in three tellings stood in
 * that note, under a complete new line). `before`: the card before the write (null: it is new), so only
 * a note of words it held is read apart (splitEarlier); a head a node typed itself stays its summary.
 * Only the words of this write are judged (2026-12-04: four wrong tellings of one day blamed a writer for a
 * label in his own message or in an answer row another write had filed): an answer `before` already held
 * is read with the earlier note as older words, never as the summary. A card line and a status line pass the
 * card read under the store's lock; thread_update and the letter door read it just before their write, so a
 * merge landing in between is judged as the write's words (a rare false alarm of the same class, accepted). Pure.
 */
export function answeredFace(t: OrgThread, before?: OrgThread | null, related: RelatedTitles = {}): CardFace {
  // threads_reply_is_card: the card draws every unread exchange whole, so the face reads the same view (thread-view.ts cardView `reply`).
  const reply = replyIsCardNow();
  const card = cardView(t, undefined, reply ? { reply: true } : undefined);
  const words = (x: (typeof card.unread)[number]) => (x.answer?.text ?? x.opener?.text ?? '').trim();
  const shown = card.unread.filter((x) => words(x) && words(x) !== card.summary.text);
  const under = shown.filter((x) => !stoodBefore(x, before)).map(words);
  const { head: main, note: earlier } = splitEarlier(card.summary.text, before === undefined ? undefined : before ? cardWordsOf(before) : '');
  const older = [earlier, card.summary.earlier?.trim(), ...shown.filter((x) => stoodBefore(x, before)).map(words)].filter(Boolean).join('\n\n');
  const hisRows = reply ? hisRowsOnCard(t, card) : [];
  const movedFrom = related.movedFrom ?? movedFromWords(t);
  return withExtras({ title: t.title, summary: [main, ...under].join('\n\n'), ...(older ? { earlier: older } : {}) }, { ...related, ...(movedFrom ? { movedFrom } : {}), hisRows });
}

/**
 * The node's words of `x` stood on the card before the write: its first post, or an answer under a message
 * of his, the same words then. `before` unknown (undefined) or none (a new card): every word is the write's. Pure.
 */
function stoodBefore(x: { messages: readonly { id: string }[]; answer?: { text: string }; opener?: { text: string } }, before: OrgThread | null | undefined): boolean {
  if (!before) return false;
  if (x.opener) return before.opener?.text.trim() === x.opener.text.trim();
  const text = x.answer?.text.trim();
  return !!text && x.messages.some((m) => before.messages.find((b) => b.id === m.id)?.answer?.text.trim() === text);
}

/**
 * The write put a summary in his sight: answered and open now, newly so or with new words, and with
 * something on it he has not read (hasThreadNews, hasUnreadReply). A line that only repeats a state on
 * a card he read whole tells nothing and changes nothing: its gap waits for the node's next new words
 * there (2026-12-05: 100 s after he acknowledged everything on a card, a repeated state was read, a
 * gap told, and the rewrite brought the card back). Pure but for the reply-card switch.
 */
export function putsInSight(before: OrgThread | undefined, after: OrgThread): boolean {
  if (after.state !== 'answered' || after.closed) return false;
  if (!hasThreadNews(after) && !hasUnreadReply(after)) return false;
  return !before || before.state !== 'answered' || !!before.closed || (before.reply ?? '') !== (after.reply ?? '');
}

/** How many tellings one card gets before it goes quiet, whatever its words. */
export const TELL_MAX = 2;
const TELL_MS = TOLD_WINDOW_MS;
const TOLD_MAX = 500;
type Told = { count: number; sigs: string[]; gaps: string[]; at: number };
/**
 * Per card (its task and thread): the tellings so far, the signatures of the wordings told and the gaps told
 * in the model's words. Kept with the card too (`fullTold`, card-full-told.ts): a restart forgets this map,
 * never the card's count.
 */
const tellings = new Map<string, Told>();
/**
 * Per card: the signature of the face its last read settled (read whole, or its gap told), so the same words are
 * not read again, and whether it read whole: a gap told before a whole read is news again when it comes back. A gap
 * read but never told (no session to tell) settles nothing: those words are read again.
 */
const lastRead = new Map<string, { sig: string; whole: boolean }>();
function readNow(key: string, sig: string, whole = false): void {
  lastRead.delete(key);
  if (lastRead.size >= TOLD_MAX) lastRead.delete(lastRead.keys().next().value!);
  lastRead.set(key, { sig, whole });
}
/**
 * threads_ask_is_needs: per card, the ask tellings so far, a record of their own (2026-12-06 review): an ask told never
 * counts toward the gap's TELL_MAX, adds to its words told, or moves its read mark (lastRead). Kept in memory only: a
 * restart may tell an ask once more, never a gap.
 */
const askTellings = new Map<string, Told>();
/** How many ask tellings one card gets, apart from its gap tellings. */
export const ASK_TELL_MAX = 2;
/** Line reads under way, so a test (and nothing else) can wait for them. */
const pending = new Set<Promise<unknown>>();

/** Test seam: forget every telling held in memory (as a restart does; the cards keep theirs). */
export function clearCardFull(): void { tellings.clear(); lastRead.clear(); askTellings.clear(); }
/** Test seam: what the gap telling keeps of one card (its tellings and its read mark), as copies. */
export function gapStateOf(taskId: string, threadId: string): { told?: Told; last?: { sig: string; whole: boolean } } {
  const key = cardKey('thread', `answered:${taskId}:${threadId}`);
  const told = tellings.get(key);
  const last = lastRead.get(key);
  return { ...(told ? { told: { ...told, sigs: [...told.sigs], gaps: [...told.gaps], at: 0 } } : {}), ...(last ? { last: { ...last } } : {}) };
}

/** The card's tellings as they count now: the larger of memory's and the card's own record, none after TELL_MS. */
function toldOf(key: string, stored: OrgThread['fullTold'], now: number): Told {
  const kept = stored ? { count: stored.count, sigs: [...stored.sigs], gaps: [...(stored.gaps ?? [])], at: Date.parse(stored.at) } : undefined;
  const best = [tellings.get(key), kept].filter((x): x is Told => !!x && now - x.at <= TELL_MS).sort((a, b) => b.count - a.count || b.at - a.at)[0];
  return best ?? { count: 0, sigs: [], gaps: [], at: now };
}
/** Tests: every line read started so far, settled. */
export async function cardFullSettled(): Promise<void> { while (pending.size) await Promise.allSettled([...pending]); }

/** The words the session is told, the model's words for what is unsaid in them. Pure. */
export function fullNote(thread: string, missing: string, reply = false): string {
  const head = `${thread} is written and his card shows it, but read alone it leaves unsaid: ${missing.replace(/[.\s]+$/, '')}. `;
  // threads_reply_is_card: the card is the reply itself, so the fix is the next reply for it, never a summary written apart.
  if (reply) return `${head}His card is your reply itself: say that in your next reply for it, its line under it, each thing named with what it is.`;
  return head + `Write the whole picture with thread_update {"id":"${thread}","reply":"..."}: up to 2,000 characters, lists welcome, each thing named with what it is.`;
}

/** Where a session's summary reached his sight. */
export type FullDoor = 'thread_update' | 'thread_create' | 'card_line' | 'status_line' | 'letter' | 'decision_since';

/**
 * The read of one answered card a session's write put in his sight, and the telling, if any (null:
 * the switch off, not put in sight, the same face as its last read, whole, no answer, told already for
 * these words or for the same gap in other words (sameGap), or quiet after TELL_MAX). `awaited`: whether
 * a call still waits for this read's answer (opCardRead); none: nobody does (a line read after the turn), so
 * the confirm runs on its own cap. `note`, `sig` and `gap` are the gap's telling alone. With threads_ask_is_needs, the
 * ask read (card-ask.ts) runs beside the gap read: done by the gap's result, its telling is `ask`, told beside the
 * gap's and recorded apart; else it is told on its own once done (askLater), to `sessionId` or the task's delivery
 * session. Logs one row per read: ids, verdict, ms, the door. Never throws.
 */
export async function readAnswered(input: { taskId: string; sessionId?: string; before: OrgThread | undefined; after: OrgThread; door: FullDoor; now?: number; awaited?: () => boolean }): Promise<{ note: string | null; verdict: WholeJudgement['verdict'] | 'off' | 'skipped'; sig?: string; gap?: string; ask?: AskTold }> {
  const { taskId, after, door } = input;
  try {
    if (!(await cardFullOn())) return { note: null, verdict: 'off' };
    if (!putsInSight(input.before, after)) return { note: null, verdict: 'skipped' };
    const now = input.now ?? Date.now();
    const key = cardKey('thread', `answered:${taskId}:${after.id}`);
    const told = toldOf(key, after.fullTold, now);
    if (told.count >= TELL_MAX) {
      log.task.info('card full: quiet after tellings', { taskId, threadId: after.id, door, tellings: told.count });
      return { note: null, verdict: 'skipped' };
    }
    const face = answeredFace(after, input.before ?? null, await relatedTitles(taskId, after));
    // The words its last read judged, again (2026-12-04: a card was read on unchanged words a day old): nothing new to read.
    const sig = wholeSig(face, FULL_ANSWERED_RULES);
    const last = lastRead.get(key);
    if (last?.sig === sig) {
      log.task.info('card full: read skipped, the same words as its last read', { taskId, threadId: after.id, door });
      return { note: null, verdict: 'skipped' };
    }
    // threads_ask_is_needs: the ask read, started beside the gap read (which is the same with the switch on or off).
    const askRead = (await askIsNeedsOn()) ? readAsk({ card: cardFaceText(face), taskId, ref: after.id }) : null;
    let asked: AskRead | undefined;
    void askRead?.then((a) => { asked = a; });
    const j = await judgeCardWhole(face, taskId, now, { rules: FULL_ANSWERED_RULES, maxTokens: FULL_MAX_TOKENS, confirm: true, votes: ANSWERED_VOTES, awaited: input.awaited ?? (() => false), ref: after.id });
    // Rule K (card-full-confirm.ts outOfScopeOnAnswered, over every vote): a gap of the kind COUNT_MEMBERS is not told
    // on an answered card; the read counts as read (its face is not read again) but is no whole read: it keeps the mark
    // the last read left (2026-12-04 review: a whole read before it still makes a gap told earlier news when it comes
    // back), so a gap told before stays told (sameGap) unless the card read whole since, and no telling is counted.
    const outOfScope = j.verdict === 'missing' && outOfScopeOnAnswered(j.votes ?? []);
    const votes = (j.votes?.length ?? 0) > 1 ? { votes: j.votes!.map((v) => ({ verdict: v.verdict, ...(v.label ? { label: v.label } : {}) })) } : {};
    log.task.info('card full: read', { taskId, threadId: after.id, door, verdict: outOfScope ? 'whole' : j.verdict, called: j.called, ms: j.ms, ...(j.confirm ? { confirm: j.confirm } : {}), ...(j.label ? { label: j.label } : {}), ...votes, ...(outOfScope ? { outOfScope: true } : j.verdict === 'missing' ? { missing: j.missing } : {}) });
    const reply = after.replyIs === 'reply';
    const gap = gapOf(j, outOfScope, { key, told, last, taskId, threadId: after.id, door, reply });
    // The ask read done by now joins this note; one still running is told on its own once done, never waited on here.
    const ask = asked ? askTelling(asked, key, sig, after.id, reply, now) : null;
    if (askRead && !asked) askLater(askRead, { key, sig, after, reply, taskId, sessionId: input.sessionId });
    if (!gap.note && !ask) return { note: null, verdict: gap.verdict };
    // Counted only once it reached the session (noteTold, noteAskTold), never here.
    return { note: gap.note, verdict: gap.verdict, ...(gap.note ? { sig: j.sig, gap: gap.gap } : {}), ...(ask ? { ask } : {}) };
  } catch (err) {
    log.task.warn('card full: read failed, the card stands as written', { taskId, threadId: after.id, door, error: err instanceof Error ? err.message : String(err) });
    return { note: null, verdict: 'unknown' };
  }
}

/** An ask's telling: its note, the face it was read on and its words, as its own record keeps them. */
type AskTold = { note: string; sig: string; gap: string };

/**
 * What an ask read comes to: its telling, unless it found no ask, the card had ASK_TELL_MAX ask tellings, or this ask
 * was told already on the same face or in other words (sameGap). Reads the ask's own record only, never the gap's.
 * Pure but for that record.
 */
function askTelling(a: AskRead, key: string, faceSig: string, thread: string, reply: boolean, now: number): AskTold | null {
  if (a.verdict !== 'asks' || !a.what) return null;
  const told = askTellings.get(key);
  const live = told && now - told.at <= TELL_MS ? told : undefined;
  const gap = askGap(a.what);
  if (live && (live.count >= ASK_TELL_MAX || live.sigs.includes(faceSig) || live.gaps.some((g) => sameGap(g, gap)))) return null;
  return { note: askNote(thread, a.what, reply, a.kind), sig: faceSig, gap };
}

/** An ask telling that reached the session, in its own record; one that took the place of its own earlier ride takes its count. */
function noteAskTold(taskId: string, threadId: string, t: AskTold, now = Date.now(), replaced = false): void {
  const key = cardKey('thread', `answered:${taskId}:${threadId}`);
  const had = askTellings.get(key);
  const told = had && now - had.at <= TELL_MS ? had : { count: 0, sigs: [], gaps: [], at: now };
  askTellings.delete(key);
  if (askTellings.size >= TOLD_MAX) askTellings.delete(askTellings.keys().next().value!);
  askTellings.set(key, { count: told.count + (replaced && told.count ? 0 : 1), sigs: [...told.sigs, t.sig].slice(-ASK_TELL_MAX), gaps: [...told.gaps, t.gap].slice(-ASK_TELL_MAX), at: now });
}

/** An ask read still running when the gap read's result was in: told on its own once done (tellNotes). Never throws. */
function askLater(read: Promise<AskRead>, c: { key: string; sig: string; after: OrgThread; reply: boolean; taskId: string; sessionId?: string }): void {
  const run = (async () => {
    const t = askTelling(await read, c.key, c.sig, c.after.id, c.reply, Date.now());
    if (!t) return;
    const sid = c.sessionId ?? await deliverySession(c.taskId);
    if (!sid) { log.task.info('card full: no session to tell', { taskId: c.taskId, threads: [c.after.id] }); return; }
    await tellNotes(c.taskId, sid, [{ kind: 'ask', thread: c.after.id, note: t.note, sig: t.sig, gap: t.gap, stored: c.after.fullTold }]);
  })().catch((err: unknown) => { log.task.warn('card full: ask not told', { taskId: c.taskId, threadId: c.after.id, error: err instanceof Error ? err.message : String(err) }); });
  trackInFlight(pending, run);
}

/**
 * What a read's gap comes to (readAnswered): told (its note and words) unless rule K takes it, the card read whole, these
 * words were told already, or the same gap in other words was (sameGap) and the card has not read whole since. Marks
 * the face as read (readNow) the way each outcome settles it.
 */
function gapOf(j: WholeJudgement, outOfScope: boolean, c: { key: string; told: Told; last: { whole: boolean } | undefined; taskId: string; threadId: string; door: FullDoor; reply: boolean }): { note: string | null; verdict: WholeJudgement['verdict']; gap?: string } {
  if (outOfScope) { readNow(c.key, j.sig, c.last?.whole ?? false); return { note: null, verdict: 'whole' }; }
  if (j.verdict === 'whole') readNow(c.key, j.sig, true);
  if (j.verdict !== 'missing') return { note: null, verdict: j.verdict };
  if (c.told.sigs.includes(j.sig)) { readNow(c.key, j.sig); return { note: null, verdict: 'missing' }; }
  const gap = j.missing ?? 'what the things it names are';
  // The same gap told already in other words (2026-12-04: told twice in four minutes, once per line its writer wrote),
  // unless the card read whole since: then it came back, and is news.
  if (!c.last?.whole && c.told.gaps.some((g) => sameGap(g, gap))) {
    readNow(c.key, j.sig);
    log.task.info('card full: the same gap told already', { taskId: c.taskId, threadId: c.threadId, door: c.door, tellings: c.told.count });
    return { note: null, verdict: 'missing' };
  }
  return { note: fullNote(c.threadId, gap, c.reply), verdict: 'missing', gap };
}

/**
 * A telling that reached the session: in a call's own answer, or riding its next message. One that
 * took the place of an earlier one still riding (the same card, not yet delivered) takes its count
 * instead of adding one (2026-12-02 review: a telling with no session, or replaced before it was
 * delivered, used up one of the two).
 */
function noteTold(taskId: string, threadId: string, sig: string, gap: string, stored: OrgThread['fullTold'], now = Date.now(), replaced = false): void {
  const key = cardKey('thread', `answered:${taskId}:${threadId}`);
  const told = toldOf(key, stored, now);
  const next = { count: told.count + (replaced && told.count ? 0 : 1), sigs: [...told.sigs, sig].slice(-TELL_MAX), gaps: [...told.gaps, gap].filter(Boolean).slice(-TELL_MAX), at: now };
  tellings.delete(key);
  if (tellings.size >= TOLD_MAX) tellings.delete(tellings.keys().next().value!);
  tellings.set(key, next);
  if (sig) readNow(key, sig);
  const kept = keepFullTold(taskId, threadId, next).catch((err: unknown) => { log.task.warn('card full: telling not kept on the card', { taskId, threadId, error: err instanceof Error ? err.message : String(err) }); });
  trackInFlight(pending, kept);
}

/**
 * Card lines and status lines, read after the turn's end (the session waits on nothing): each thread
 * the write changed that it put in his sight is read, and what is unsaid rides to the session that
 * wrote it (its next message, its next status question's row: reply-card-told.ts tellRefusals).
 * `sessionId`: the writer; none (a reply's card lines), the task's delivery session. Returns at once.
 */
export function readLinesLater(input: { taskId: string; sessionId?: string; before: Pick<ThreadsFile, 'threads'> | null; changed: readonly string[]; door: FullDoor }): void {
  if (!input.changed.length) return;
  const run = (async () => {
    if (!(await cardFullOn())) return;
    const { readThreads } = await import('./threads-store.js');
    const after = (await readThreads(input.taskId)).threads;
    const notes: Note[] = [];
    for (const id of input.changed) {
      const t = after.find((x) => x.id === id);
      if (!t) continue;
      const r = await readAnswered({ taskId: input.taskId, ...(input.sessionId ? { sessionId: input.sessionId } : {}), before: input.before?.threads.find((x) => x.id === id), after: t, door: input.door });
      if (r.note) notes.push({ kind: 'gap', thread: id, note: r.note, sig: r.sig ?? '', gap: r.gap ?? '', stored: t.fullTold });
      if (r.ask) notes.push({ kind: 'ask', thread: id, ...r.ask, stored: t.fullTold });
    }
    if (!notes.length) return;
    const sid = input.sessionId ?? await deliverySession(input.taskId);
    if (!sid) { log.task.info('card full: no session to tell', { taskId: input.taskId, threads: notes.map((n) => n.thread) }); return; }
    await tellNotes(input.taskId, sid, notes);
  })().catch((err: unknown) => { log.task.warn('card full: lines not read', { taskId: input.taskId, door: input.door, error: err instanceof Error ? err.message : String(err) }); });
  trackInFlight(pending, run);
}

/**
 * The threads a status answer's or a reply's lines changed whose card the read reads after the turn (status-threads.ts
 * applyThreadLines): a thread its lines opened, and one a line wrote words or a state on. A close the session ended
 * it with is read only for the words its fallback carries (a close the card refuses is written answered with the
 * line's words, which reach him: review 2026-12-04); a fallback with none brings the card back on its old words, no
 * summary of the session's (2026-12-04: a card the status answer ended, back in sight on words a day old, was read
 * and told), and a close made puts nothing in his sight. Nor one only Walnut moved in the same write (the ask's
 * place, a split), nor a mark alone. Left: a line's card merged into an older one saying the same reply
 * (thread-one-reply.ts) brings its words to that older card, which is not read. Pure.
 */
export function linesToRead(changed: readonly string[], writes: readonly { id: string; patch: ThreadPatch; fallback?: ThreadPatch }[], had: ReadonlySet<string>): string[] {
  const words = (p: ThreadPatch | undefined) => !!p && (p.reply !== undefined || p.title !== undefined);
  const wrote = new Set(writes.filter((w) => (w.patch.close ? words(w.fallback) : w.patch.state !== undefined || words(w.patch))).map((w) => w.id));
  return changed.filter((id) => wrote.has(id) || !had.has(id));
}

/** One thread a write changed, read the same way after it (a decision line's `since` words on the card it answers). Returns at once. */
export function readThreadLater(input: { taskId: string; sessionId?: string; before: OrgThread; door: FullDoor }): void {
  readLinesLater({ taskId: input.taskId, ...(input.sessionId ? { sessionId: input.sessionId } : {}), before: { threads: [input.before] }, changed: [input.before.id], door: input.door });
}

/**
 * One telling for a session, with the card's own record of its tellings as read. A gap rides as a `thin` refusal; an
 * ask (threads_ask_is_needs) as an `asks` one, under its own ride key, so neither takes the other's place.
 */
type Note = { kind: 'gap' | 'ask'; thread: string; note: string; sig: string; gap: string; stored: OrgThread['fullTold'] };

/** Tell `notes` to `sid` on its next message; each counts only once its ride was accepted, in its own record. */
async function tellNotes(taskId: string, sid: string, notes: readonly Note[]): Promise<void> {
  const [{ refusal, tellRefusals }, { ridingKeys }] = await Promise.all([import('./reply-card-told.js'), import('../sessions/status-riding.js')]);
  const riding = new Set(ridingKeys(sid));
  const kindOf = (n: Note) => (n.kind === 'ask' ? 'asks' : 'thin');
  const out = await tellRefusals({ taskId, sessionId: sid, refusals: notes.map((n) => (n.kind === 'ask' ? refusal.asks : refusal.thin)(n.thread, n.note)), turnEnd: new Date().toISOString() });
  for (const n of notes) {
    if (!out.some((r) => r.told && r.kind === kindOf(n) && r.thread === n.thread)) continue;
    const replaced = riding.has(`card-line:${n.thread}:${kindOf(n)}`);
    if (n.kind === 'ask') noteAskTold(taskId, n.thread, n, Date.now(), replaced);
    else noteTold(taskId, n.thread, n.sig, n.gap, n.stored, Date.now(), replaced);
  }
}

/** The session a note to a card's writer goes into now: its delivery session (its queue rows keep their ids when it is replaced). */
export async function deliverySession(taskId: string): Promise<string | undefined> {
  const [{ getSessionsForTask }, { pickDeliverySession }] = await Promise.all([import('../session-tracker.js'), import('../routines/session-target.js')]);
  return pickDeliverySession(await getSessionsForTask(taskId))?.claudeSessionId ?? undefined;
}

/**
 * How long a call's answer waits for the read of the card it wrote. A session on another host has
 * about 12 s before its call reads as lost, and the read may take card-whole.ts WHOLE_CAP_MS (8 s):
 * past this, the call answers at once and what the read finds rides the session's next message.
 * With the confirm read (card-full-confirm.ts) a MISSING takes two reads: about 3.6 s at the median (the first read
 * 2.1 s, the confirm 1.5 s, measured 2026-12-04), so most tellings ride the next message, and a rule K or NOT_NEEDED
 * outcome past the limit answers `{}`, never `card_whole`. Kept at 2.5 s on purpose: the write's own answer stays fast.
 * Past it nobody waits, so a confirm that starts then runs on its own cap (card-full-confirm.ts CONFIRM_ALONE_MS),
 * outside the call's deadline, not on what the first read left of the write's 8 s cap.
 */
export const ANSWER_READ_MS = 2_500;

/**
 * thread_update, thread_create (web/routes/org-threads-v1.ts) and a routine letter filed as a card
 * (human-inbox/letter-to-thread.ts): the read of the card the call wrote, as its answer's fields:
 * `card_note` (what it leaves unsaid, for the session) or `card_whole` (read whole: the op does not
 * ask to cut it short). A read past ANSWER_READ_MS is told on `sessionId`'s next message instead
 * (none: the task's delivery session). Only a session's write; never a person's. Never throws.
 */
export async function opCardRead(input: { taskId: string; by: string; sessionId?: string; before: OrgThread | undefined; after: OrgThread | undefined; door: FullDoor }): Promise<{ card_note?: string; card_whole?: true }> {
  if (input.by === 'human' || !input.after) return {};
  const after = input.after;
  // Past ANSWER_READ_MS nobody waits for this read: a confirm it starts then runs on its own cap (card-full-confirm.ts).
  let waiting = true;
  const read = readAnswered({ taskId: input.taskId, ...(input.sessionId ? { sessionId: input.sessionId } : {}), before: input.before, after, door: input.door, awaited: () => waiting });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quick = await Promise.race([read, new Promise<null>((r) => { timer = setTimeout(() => r(null), ANSWER_READ_MS); timer.unref?.(); })])
    .finally(() => { if (timer) clearTimeout(timer); });
  if (!quick) {
    waiting = false;
    log.task.info('card full: read past the answer\'s deadline, told on the next message', { taskId: input.taskId, threadId: after.id, door: input.door });
    const late = read.then(async (r) => {
      if (!r.note && !r.ask) return;
      const sid = input.sessionId ?? await deliverySession(input.taskId);
      const notes: Note[] = [
        ...(r.note ? [{ kind: 'gap' as const, thread: after.id, note: r.note, sig: r.sig ?? '', gap: r.gap ?? '', stored: after.fullTold }] : []),
        ...(r.ask ? [{ kind: 'ask' as const, thread: after.id, ...r.ask, stored: after.fullTold }] : []),
      ];
      if (sid) await tellNotes(input.taskId, sid, notes);
      else log.task.info('card full: no session to tell', { taskId: input.taskId, threads: [after.id] });
    }).catch((err: unknown) => { log.task.warn('card full: a late read not told', { taskId: input.taskId, door: input.door, error: err instanceof Error ? err.message : String(err) }); });
    trackInFlight(pending, late);
    return {};
  }
  // The call's own answer carries it: told, each in its own record.
  if (quick.note) noteTold(input.taskId, after.id, quick.sig ?? '', quick.gap ?? '', after.fullTold);
  if (quick.ask) noteAskTold(input.taskId, after.id, quick.ask);
  const note = [quick.note, quick.ask?.note].filter(Boolean).join('\n');
  return note ? { card_note: note } : quick.verdict === 'whole' ? { card_whole: true } : {};
}
