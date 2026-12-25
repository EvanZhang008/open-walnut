/**
 * What is gone of the decisions he settled, put back on their threads (step `questions` of thread-one-shape-run.ts; found
 * by thread-questions-lost.ts). Pure, and it only adds:
 *  - the question itself, where only his pick is left: a message of its own, settled by that pick, with the words, the
 *    choices and the time it was asked, under the message it stood under then, else his newest one before it was asked;
 *  - the choices whole (ThreadReply.choices) on a question that kept the labels alone;
 *  - which one he picked (`acted.pick`) on a question settled before its message kept that.
 * No text, label, act or read mark that is there changes. Each is put alone, and only when what he has to read, decide or
 * is owed is the same after it; a message that still waits for its answer gets nothing under it, for it would read as one.
 */
import { storedChoices, withChoices, type AskChoice, type Picked } from './thread-ask-choices.js';
import { asks, waitsOn } from './thread-merged-back.js';
import { REPLY_ID_RE } from './thread-message-fields.js';
import { isRaw, refOf, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { choseOn, pickAdded } from './thread-picked.js';
import { replyPlace, type ThreadReply } from './thread-requests.js';
import { standsIn } from './thread-text-stands.js';
import { newReplyId } from './threads-model.js';

/** A question as a source has it. `id`, `head`: its message then and the one it stood under, when it had one. */
export interface Asked { ask_id?: string; at?: string; ask?: string; text?: string; choices: AskChoice[]; id?: string; head?: string }
/** The question his message `message` picked on, gone from the thread. */
export interface LostQuestion { message: string; picked_at: string; source: string; asked: Asked; /** None: words of his own. */ pick?: Picked }
/** The choices of the question `reply` (its id or name), whole. */
export interface LostChoices { reply: string; source: string; choices: AskChoice[] }
/** What he picked on the question `reply`, at `at`. `acted`: the time of the act it was looked up for; none, it had no act. */
export interface LostPick { reply: string; source: string; at: string; pick: Picked; acted?: string }
/** What one thread gets back. */
export interface Questions { asked: LostQuestion[]; choices: LostChoices[]; picks: LostPick[] }

export type LeftWhy = 'there' | 'no_words' | 'no_time' | 'no_message' | 'only_one_that_waits' | 'would_change_more' | 'not_its_labels' | 'pick_there';
export interface QuestionsBack {
  made: Raw;
  put: Array<{ reply: string; message: string; source: string }>;
  filled: Array<{ reply: string; source: string }>;
  picked: Array<{ reply: string; source: string }>;
  left: Array<{ /** His pick, or the question that keeps its labels alone. */ message?: string; reply?: string; why: LeftWhy }>;
}

const isStr = (x: unknown): x is string => typeof x === 'string' && !!x;
/** A choice that says more than its label. */
export const saysMore = (choices: readonly AskChoice[]): boolean => choices.some((c) => !!c.detail || !!c.recommended);

/** The message (or first post) a question goes under. */
function headOf(t: Raw, q: LostQuestion, waits: ReadonlySet<unknown>): Raw | undefined {
  const heads: Raw[] = [];
  withHeads(t, (h) => { if (h.req !== undefined && !waits.has(h.id)) heads.push(h); return h; });
  const before = heads.filter((h) => h !== t.opener && isStr(h.at) && h.at <= q.asked.at! && h.id !== q.message);
  return heads.find((h) => q.asked.head !== undefined && h.id === q.asked.head)
    ?? before.reduce<Raw | undefined>((a, b) => (a && String(a.at) > String(b.at) ? a : b), undefined) ?? heads.find((h) => h === t.opener);
}

/** A message of the node on `t` says these words already. */
function standsOn(t: Raw, words: string): boolean {
  let is = false;
  withHeads(t, (h) => { is ||= repliesIn(h).some((r) => isStr(r.text) && standsIn(words, r.text)); return h; });
  return is;
}

/** `kept` with its question under the message where it belongs, or why not. */
function asking(kept: Raw, q: LostQuestion, waits: ReadonlySet<unknown>, there: ReadonlySet<unknown>): { made: Raw; reply: string } | LeftWhy {
  const { asked } = q, labels = asked.choices.map((c) => c.label), words = [asked.text, asked.ask].filter((x): x is string => isStr(x) && !!x.trim());
  // Words it was asked with that stand in another message already are not said twice: it says what he decides.
  const text = !asked.id && words.length > 1 && standsOn(kept, words[0]!) ? words[1] : words[0];
  if (!text) return 'no_words';
  if (!isStr(asked.at)) return 'no_time';
  const id = asked.id && REPLY_ID_RE.test(asked.id) ? asked.id : newReplyId(`${String(kept.id)}|${q.message}|${asked.ask_id}|asked`);
  // Its message may have come onto the thread since it was looked for, under an id of its own.
  let here = there.has(id);
  withHeads(kept, (h) => { here ||= !!asked.ask_id && repliesIn(h).some((r) => isStr(r.askId) && r.askId.toLowerCase() === asked.ask_id!.toLowerCase()); return h; });
  if (here) return 'there';
  const head = headOf(kept, q, waits);
  if (!head) return waits.size ? 'only_one_that_waits' : 'no_message';
  const n = typeof kept.nextN === 'number' ? kept.nextN : undefined;
  const place = repliesIn(head).reduce((k, x) => Math.max(k, isStr(x.name) ? replyPlace(x.name) : 0), 0) + 1;
  const reply = choseOn({
    name: `${isStr(head.round) ? head.round : 'A'}${place}`, id, ...(n !== undefined ? { n } : {}), at: asked.at, filedAt: asked.at, kind: 'ask', from: 'ask', text,
    ...(asked.ask ? { ask: asked.ask } : {}), ...(labels.length ? { options: labels } : {}), ...(saysMore(asked.choices) ? { choices: asked.choices } : {}), ...(asked.ask_id ? { askId: asked.ask_id } : {}),
  } as ThreadReply, q.picked_at, q.pick);
  const made = withHeads(kept, (h) => (h === head ? { ...h, replies: [...(Array.isArray(h.replies) ? h.replies as unknown[] : []), reply] } : h));
  return { made: n !== undefined ? { ...made, nextN: n + 1 } : made, reply: id };
}

/** `kept` with those choices beside the labels of the question they are of; null when it has other labels, or choices already. */
function filled(kept: Raw, c: LostChoices): Raw | null {
  let one = 0;
  const made = withHeads(kept, (h) => (repliesIn(h).some((r) => refOf(r) === c.reply) ? { ...h, replies: (h.replies as unknown[]).map((r) => {
    if (!isRaw(r) || refOf(r) !== c.reply || r.choices !== undefined || !storedChoices(c.choices)) return r;
    const next = withChoices(r as { options?: string[]; choices?: AskChoice[] }, { choices: c.choices, item: true });
    if (next !== r) one++;
    return next;
  }) } : h));
  return one === 1 ? made : null;
}

/** `kept` with his pick on its question; null when it is not there, has one, or was settled in another way since. */
function pickPut(kept: Raw, p: LostPick): Raw | null {
  let one = 0;
  const made = withHeads(kept, (h) => (repliesIn(h).some((r) => refOf(r) === p.reply) ? { ...h, replies: (h.replies as unknown[]).map((r) => {
    if (!isRaw(r) || refOf(r) !== p.reply || r.kind !== 'ask' || (p.acted === undefined ? r.acted !== undefined : !(isRaw(r.acted) && r.acted.at === p.acted && r.acted.how === 'choice' && r.acted.pick === undefined))) return r;
    one++;
    return pickAdded(r as unknown as ThreadReply, p.at, p.pick);
  }) } : h));
  return one === 1 ? made : null;
}

/** `kept` with what is gone of its decisions back on it. `there`: the ids of every reply of its node, those put here added. */
export function questionsBack(kept: Raw, lost: Questions, read: ReadBy, now: number, there: Set<unknown>): QuestionsBack {
  const out: QuestionsBack = { made: kept, put: [], filled: [], picked: [], left: [] }, was = asks(kept, read, now), waits = waitsOn(kept, read);
  const fits = (made: Raw): boolean => { const is = asks(made, read, now); return (['unread', 'decisions', 'unanswered'] as const).every((k) => is[k] === was[k]); };
  for (const q of [...lost.asked].sort((a, b) => String(a.asked.at).localeCompare(String(b.asked.at)))) {
    const x = asking(out.made, q, waits, there), why = typeof x === 'string' ? x : fits(x.made) ? null : 'would_change_more';
    if (why || typeof x === 'string') { out.left.push({ message: q.message, why: why ?? 'no_words' }); continue; }
    out.made = x.made; there.add(x.reply); out.put.push({ reply: x.reply, message: q.message, source: q.source });
  }
  for (const c of lost.choices) {
    const made = filled(out.made, c), why = !made ? 'not_its_labels' : fits(made) ? null : 'would_change_more';
    if (why || !made) { out.left.push({ reply: c.reply, why: why ?? 'not_its_labels' }); continue; }
    out.made = made; out.filled.push({ reply: c.reply, source: c.source });
  }
  for (const p of lost.picks) {
    const made = pickPut(out.made, p), why = !made ? 'pick_there' : fits(made) ? null : 'would_change_more';
    if (why || !made) { out.left.push({ reply: p.reply, why: why ?? 'pick_there' }); continue; }
    out.made = made; out.picked.push({ reply: p.reply, source: p.source });
  }
  return out;
}
