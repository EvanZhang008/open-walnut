/**
 * What merges did to the questions of the cards that went away, counted from what is stored and never touched: how many the user answered,
 * acknowledged or still has to answer, and how many a merge ended with no act of the user. A merge carried the first post of a card with its
 * questions and left only the newest open; every one asked before it was filed as over at the time of the merge (thread-message-numbers.ts
 * carryFirstPosts). A question under a message of the user went with its own mark.
 *
 * Which question a merge ended: the record of the card that went keeps its first post as it was (`mergeKept.from`), and the question waits
 * there, while the same message on the card that stays is over since the very time of the merge, with no act of the user, no choice, no reason
 * and nothing in its place. One the card that stays asks too, under the same id or in the very same words and choices, was joined with it and
 * is no loss. Without that record (deleted seven days after the merge) the end at the time of the merge is all there is: `unclear`.
 *
 * Asked through GET /api/v1/thread-closed-unread (thread-closed-unread.ts). Reads only.
 */
import { decisionSettled, waitsByMark } from './decision-mark.js';
import { sameDecisionId } from './ask-id-words.js';
import { waitingOnCard } from './asked-answer.js';
import { repliesOn } from './thread-return.js';
import type { ThreadReply } from './thread-requests.js';
import type { OrgThread } from './threads-model.js';

type QuestionEnd = 'answered' | 'acknowledged' | 'waiting' | 'joined' | 'ended_otherwise' | 'unclear' | 'lost';
interface BroughtQuestion { id: string; from: string; card: string; end: QuestionEnd; at: string; closed: boolean; /** With `lost`: a record names what took its place, or its very id is asked or answered on another card of the task. */ replaced: boolean }
export interface MergeQuestions {
  /** Cards that went into one read here; of those, the ones whose own record is still kept. */
  merges: number; records: number;
  /** The questions they brought, by how each stands. */
  questions: number; ends: Record<QuestionEnd, number>;
  /** Of `lost`. */
  lost: { open_cards: number; closed_cards: number; last_7_days: number; older: number; replaced_by_id: number };
  older_holds: typeof OLDER_HOLDS;
  list: Array<{ task: string; card: string; from: string; question: string; at: string; closed: boolean }>;
}
const OLDER_HOLDS = 'a merged card\'s own record is deleted seven days after the merge, so an older loss can only be unclear, and one on a card deleted since is in no number';
const noQuestions = (): MergeQuestions => ({ merges: 0, records: 0, questions: 0, ends: { answered: 0, acknowledged: 0, waiting: 0, joined: 0, ended_otherwise: 0, unclear: 0, lost: 0 }, lost: { open_cards: 0, closed_cards: 0, last_7_days: 0, older: 0, replaced_by_id: 0 }, older_holds: OLDER_HOLDS, list: [] });

const labelsOf = (r: Pick<ThreadReply, 'options'>): string => (r.options ?? []).join('\n');
const isQuestion = (r: ThreadReply): r is ThreadReply & { id: string; askId: string; ask: string } => !!r.id && !!r.askId && !!r.ask;
const hopsOf = (r: ThreadReply): string[] => { const out: string[] = []; for (let h = r.was; h; h = h.was) out.push(h.thread); return out; };

/** A merge onto a card of another task is two writes, a moment apart: the end it gave a question and its own record have two times. */
const apart = (a: string | undefined, b: string): number => Math.abs(Date.parse(a ?? '') - Date.parse(b));
const sameMoment = (a: string | undefined, b: string): boolean => apart(a, b) <= 5_000;
/** An end this near a merge may be that merge's, when its second write came late: nothing says so. */
const NEAR_MS = 60_000;

/** How the question `r` on `card` stands. `went`: the card it came from, as that merge recorded it; `at`: the time of the merge. Pure. */
function endOf(r: ThreadReply & { askId: string; ask: string }, card: OrgThread, went: OrgThread | undefined, at: string | undefined): QuestionEnd {
  if (r.acted?.how === 'choice' || r.acted?.ended) return 'answered';
  if (r.acted?.how === 'ack') return 'acknowledged';
  if (!card.closed && waitingOnCard(card).some((w) => sameDecisionId(w.id, r.askId))) return repliesOn(card).some((o) => o.id === r.id && !decisionSettled(o)) ? 'waiting' : 'joined';
  // One that still stood when the card was closed ended with the card.
  if (r.acted?.how !== 'legacy' || r.voidWhy) return r.acted || r.voidWhy || card.closed ? 'ended_otherwise' : 'unclear';
  const from = went?.mergeKept?.from, before = ((from?.opener as { replies?: ThreadReply[] } | undefined)?.replies ?? []).find((o) => o.id === r.id);
  // It waited there: left open by its own mark, or the question that card asked then.
  const waited = !!before && (waitsByMark(before) || (!decisionSettled(before) && from?.state === 'needs' && sameDecisionId(from.askId, before.askId)));
  if (!at || !sameMoment(r.acted.at, at)) return at && waited && apart(r.acted.at, at) <= NEAR_MS ? 'unclear' : 'ended_otherwise';
  // The same question on the card that stayed, whatever became of it there: one decision joined with it. One this merge ended too joins nothing.
  const endedToo = (o: ThreadReply): boolean => o.acted?.how === 'legacy' && !o.voidWhy && sameMoment(o.acted.at, at);
  if (repliesOn(card).some((o) => o.id !== r.id && !endedToo(o) && (sameDecisionId(o.askId, r.askId) || (o.ask === r.ask && labelsOf(o) === labelsOf(r))))) return 'joined';
  if (!before) return 'unclear';
  return waited ? 'lost' : 'ended_otherwise';
}

/** The questions merges brought onto the card `t`. `records`: every card record of the tasks they came from, by id; `others`: the other cards of its task. Pure. */
function questionsBrought(t: OrgThread, records: ReadonlyMap<string, OrgThread>, others: readonly OrgThread[]): BroughtQuestion[] {
  if (t.movedTo || t.mergedInto) return [];
  return repliesOn(t).filter(isQuestion).flatMap((r) => {
    const hops = hopsOf(r).filter((from) => t.was?.includes(from)), ends = hops.map((from) => ({ from, went: records.get(from), at: records.get(from)?.mergedInto?.at ?? t.wasBy?.[from]?.at }));
    if (!ends.length) return [];
    // Merged more than once: the merge that ended it is the one of that time, and of two within that moment the one it still waited at.
    const near = ends.filter((e) => e.at && sameMoment(r.acted?.at, e.at)).sort((a, b) => apart(r.acted?.at, a.at!) - apart(r.acted?.at, b.at!));
    const by = near.find((e) => endOf(r, t, e.went, e.at) === 'lost') ?? near[0] ?? ends[0]!, end = endOf(r, t, by.went, by.at);
    const elsewhere = others.some((o) => o.id !== t.id && !o.mergedInto && !o.movedTo && repliesOn(o).some((q) => sameDecisionId(q.askId, r.askId) && q.at >= (by.at ?? '')));
    return [{ id: r.askId, from: by.from, card: t.id, end, at: by.at ?? r.acted?.at ?? r.at, closed: !!t.closed, replaced: end === 'lost' && (!!r.replacedBy || elsewhere) }];
  });
}

const wentInto = (t: OrgThread): string[] => (t.movedTo || t.mergedInto ? [] : t.was ?? []);

/** What merges did, over every task: each task's cards are `seen` once, then counted once the records of all merged cards are known, as a merge may cross tasks. */
export function questionsOfMerges(now: number): { seen(task: string, cards: readonly OrgThread[]): void; counted(read: (task: string) => Promise<readonly OrgThread[]>): Promise<MergeQuestions> } {
  const records = new Map<string, OrgThread>(), took: string[] = [];
  return {
    seen(task, cards) {
      // A card that went to another task's leaves two records: the one that says what it held is read.
      for (const t of cards) if (t.mergedInto && !records.get(t.id)?.mergeKept) records.set(t.id, t);
      if (cards.some((t) => wentInto(t).length)) took.push(task);
    },
    async counted(read) {
      const out = noQuestions();
      for (const task of took) { const cards = await read(task); for (const t of cards) addQuestions(out, task, t, records, cards, now); }
      return out;
    },
  };
}

function addQuestions(to: MergeQuestions, task: string, t: OrgThread, records: ReadonlyMap<string, OrgThread>, others: readonly OrgThread[], now: number): void {
  const went = wentInto(t);
  to.merges += went.length; to.records += went.filter((id) => records.get(id)?.mergeKept).length;
  for (const q of questionsBrought(t, records, others)) {
    to.questions += 1; to.ends[q.end] += 1;
    if (q.end !== 'lost') continue;
    to.lost[q.closed ? 'closed_cards' : 'open_cards'] += 1;
    to.lost[now - Date.parse(q.at) <= 7 * 86_400_000 ? 'last_7_days' : 'older'] += 1;
    if (q.replaced) to.lost.replaced_by_id += 1;
    to.list.push({ task, card: q.card, from: q.from, question: q.id, at: q.at, closed: q.closed });
  }
}
