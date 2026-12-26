/**
 * What is gone of the decisions he settled, found and counted (thread-one-shape-run.ts, step `questions`; put back by
 * thread-questions-back.ts). Until 2026-12-25 a thread's question and its choices left with his pick: where no message of
 * the node held the question, his pick alone stayed (`answers.ask_id`), and where one did, it kept the labels alone.
 *
 * Read from the first place that has it, of those that say most:
 *  - `took`: what his own message says it took off the thread;
 *  - `item`: the options of the letter or Board choice still on the thread;
 *  - `copy` and `git`: the thread as a copy of the node, or its file in the git history (threads-history.ts), had it while
 *    it was asked, on the task it is on or came from. A few versions for each, the newest before his pick first.
 * Which one he picked, where the question does not keep it (`acted.pick`), is told by his own message that names the
 * decision, or by the record of the letter or the Board; nothing else is asked.
 * One node at a time, one version in memory, a deadline over it all: what was not reached is counted, never guessed.
 * The report is ids, times and numbers, never a word of a thread; what is to be put back is handed over beside it.
 */
import { WALNUT_HOME } from '../../constants.js';
import { yieldLoopTurn } from '../task-store-load.js';
import { choicesIn, storedChoices, type AskChoice } from './thread-ask-choices.js';
import type { LostInput } from './thread-merged-lost.js';
import { isRaw, refOf, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import { answeredAsk } from './same-question.js';
import type { HeldKind } from './held-marks.js';
import type { ItemAnswer } from './thread-item-answers.js';
import { pickedIn, pickOn } from './thread-picked.js';
import { saysMore, type Asked, type Questions } from './thread-questions-back.js';
import type { ThreadReply } from './thread-requests.js';
import { descriptionOf } from './thread-reply-view.js';
import { COMMIT_LATE_MS, threadsHistory, threadsOf, type HistoryCounts } from './threads-history.js';

/** How many versions are looked into for one question. */
const VERSIONS = 6;
const LISTED = 300;
/** The words and the question of one write carry times this near. */
const ONE_WRITE_MS = 5_000;

export const QUESTION_SOURCES = ['took', 'item', 'copy', 'git'] as const;
export type QuestionSource = (typeof QUESTION_SOURCES)[number];
/** `whole`: with the detail of a choice or the recommended one. `labels`: the labels alone. `words`: it had no choices. */
type FoundHow = 'whole' | 'labels' | 'words';
/** Why no place holds it. */
const NO_SOURCE = ['no version while it was asked', 'the versions lack it'] as const;
interface NoSource { count: number; why: Record<string, number>; by_day: Record<string, number>; first: Array<{ node: string; thread: string; message?: string; reply?: string; ask_id?: string; at: string }> }
export interface QuestionsReport {
  dry_run: true; at: string; ms: number; step: 'questions';
  nodes: { all: number; to_look_at: number; unreadable: number; /** Past the deadline: ask again with these. */ not_reached: string[] };
  /** Decisions his messages name: those with a message of their own somewhere, those asked still, and those with none, on open and closed threads. */
  picks: { all: number; with_message: number; asked_still: number; no_message: { open: number; closed: number }; /** Of those, answered again under the same id: the first asking alone comes back. */ answered_twice: number; found: Record<QuestionSource, Record<FoundHow, number>>; no_source: NoSource };
  /** Settled questions that keep the labels alone: whose choices were found whole, that never had more than labels, and those no place holds. */
  labels_only: { all: number; asked_still: number; found: Record<QuestionSource, number>; nothing_more: number; no_source: NoSource };
  /** Questions he settled by a choice with no word of which one: told by his message (`took`), by the letter or the Board (`item`), answered in his own words or by another task, or with nothing that tells. */
  picks_unsaid: { all: number; found: Pick<Record<QuestionSource, number>, 'took' | 'item'>; own_words: number; no_record: number };
  git: HistoryCounts;
}
export interface QuestionsInput extends LostInput { /** The answer of a letter or a Board choice, as its own record has it. */ itemAnswer: (kind: HeldKind, mark: Raw) => Promise<ItemAnswer | null> }
/** What each thread gets back, by node and thread. */
export type QuestionsOf = Record<string, Record<string, Questions>>;

const isStr = (x: unknown): x is string => typeof x === 'string' && !!x;
const ms = (at: unknown): number => (isStr(at) ? Date.parse(at) : NaN);
const isLive = (t: Raw): boolean => !isRaw(t.mergedInto) && !isRaw(t.movedTo);
/** A decision's id as it is compared. */
const idOf = (id: unknown): string | undefined => (isStr(id) ? id.toLowerCase() : undefined);
const raw = (x: unknown): Raw => (isRaw(x) ? x : {});
const messagesOf = (t: Raw): Raw[] => (Array.isArray(t.messages) ? t.messages.filter(isRaw) : []);
const listOf = (x: unknown): AskChoice[] => (Array.isArray(x) ? choicesIn({ options: x.filter((o): o is { label: string } => isRaw(o) && isStr(o.label)) }) : []);
const labelsOf = (x: unknown): AskChoice[] => (Array.isArray(x) ? x.filter(isStr).map((label) => ({ label })) : []);
const sameLabels = (a: readonly AskChoice[], b: readonly AskChoice[]): boolean => a.length === b.length && a.every((c, i) => c.label === b[i]!.label);
const itsOwn = (t: Raw, asked: { ask?: unknown; at?: unknown }): boolean => { const first = raw(t.opener); return (isStr(asked.at) && asked.at === first.at) || (isStr(asked.ask) && [t.title, first.text].includes(asked.ask)); };
/** The options of the letter or Board choice on `t`. `asked`: only when that question is the item's own, which its thread opened with: a done one stays on the thread, whatever it asks later. */
const itemOf = (t: Raw, asked?: { ask?: unknown; at?: unknown }): AskChoice[] => {
  const mark = (['letter', 'choice'] as const).map((k) => t[k]).find((m): m is Raw => isRaw(m) && Array.isArray(m.options) && (!!asked || m.done !== true));
  if (!mark || (asked && !itsOwn(t, asked))) return [];
  return choicesIn(mark as Parameters<typeof choicesIn>[0]);
};
/**
 * His message that answers one asking of the decision `id` on `t`: one id may be asked twice, and an answer to the other
 * asking says nothing of this one. The one its act was written from (`acted`, the same time), else his newest from when it
 * was asked until it was asked again, one sent in time before one Walnut took as late (`stale`). One he took back before it went is none.
 */
function saidOn(t: Raw, id: string | undefined, asking: { from?: unknown; until?: string; acted?: unknown }): Raw | undefined {
  const from = isStr(asking.from) ? asking.from : '', its = id === undefined ? [] : messagesOf(t).filter((m) => (idOf(answeredAsk(m as never)) ?? idOf(raw(m.repick).askId)) === id
    && raw(m.delivery).withdrawn !== true && isStr(m.at) && m.at >= from && (asking.until === undefined || m.at < asking.until));
  const late = (m: Raw): boolean => raw(m.answers).stale === true;
  return its.find((m) => m.at === asking.acted) ?? its.reduce<Raw | undefined>((a, b) => (a && (late(a) === late(b) ? String(a.at) > String(b.at) : late(b)) ? a : b), undefined);
}
const asksIt = (t: Raw, id: string): boolean => !isRaw(t.closed) && ((t.state === 'needs' && idOf(t.askId) === id) || idOf(raw(t.reportAsk).id) === id);
const how = (c: readonly AskChoice[]): FoundHow => (saysMore(c) ? 'whole' : c.length ? 'labels' : 'words');

/** Of two readings of one question, `a` with what `b` knows beyond it. */
function both(a: Asked | undefined, b: Asked): Asked {
  if (!a) return b;
  const choices = !a.choices.length || (sameLabels(a.choices, b.choices) && saysMore(b.choices)) ? b.choices : a.choices;
  return { ...b, ...a, choices };
}

/** The decision `id` as the threads of one version have it: its message, the thread that waits on it, the task's own question. Asked after `upTo` it is another asking. `stands`: it was asked still, so its choices were there whole. */
function askedIn(threads: Iterable<Raw>, id: string, upTo: number): { asked: Asked; stands: boolean } | undefined {
  let out: Asked | undefined, stands = false;
  for (const t of threads) {
    if (!isLive(t)) continue;
    withHeads(t, (h) => {
      for (const r of repliesIn(h)) if (idOf(r.askId) === id && !(ms(r.at) > upTo)) out = both({ ask_id: id, ...(isStr(r.at) ? { at: r.at } : {}), ...(isStr(r.ask) ? { ask: r.ask } : {}), ...(isStr(r.text) ? { text: r.text } : {}), choices: storedChoices(r.choices) ?? labelsOf(r.options), ...(isStr(r.id) ? { id: r.id } : {}), ...(isStr(h.id) ? { head: h.id } : {}) }, out ?? { choices: [] });
      return h;
    });
    if (t.state === 'needs' && idOf(t.askId) === id && !(ms(t.needsAt) > upTo)) {
      // Its summary is the question's own words only when it was written with it: an older one is an answer from before.
      const own = listOf(t.options), words = ms(t.replyAt) >= ms(t.needsAt) - ONE_WRITE_MS ? descriptionOf(t) : undefined;
      stands = true;
      out = both(out, { ask_id: id, ...(isStr(t.needsAt) ? { at: t.needsAt } : {}), ...(isStr(t.ask) ? { ask: t.ask } : {}), ...(isStr(words) ? { text: words } : {}), choices: own.length ? own : itemOf(t) });
    }
    const report = t.reportAsk;
    if (isRaw(report) && idOf(report.id) === id && !(ms(report.at) > upTo)) { stands = true; out = both(out, { ask_id: id, ...(isStr(report.at) ? { at: report.at } : {}), ...(isStr(report.ask) ? { ask: report.ask } : {}), choices: labelsOf(report.options) }); }
  }
  return out && { asked: out, stands };
}

/** One thing looked for: the question his message picked on, or the choices of a question that has the labels. */
interface Want { node: string; thread: Raw; places: string[]; id?: string; from: number; to: number; at: string; message?: string; reply?: string; /** Answered again under the same id then, with no word that he changed it: another asking. */ until?: string; labels: AskChoice[]; /** The question itself. */ ask?: string; /** The best reading so far. */ got?: { source: QuestionSource; asked: Asked } }

interface Version { at: number; source: QuestionSource; read: () => Promise<ReadonlyMap<unknown, Raw>> }

/** What one version says of `w`: true when nothing older need be looked into. A version from after his pick has the message with its labels alone, and says nothing of its choices. */
function readFor(w: Want, threads: ReadonlyMap<unknown, Raw>, source: QuestionSource): boolean {
  // Its own thread first: a decision may stand on two cards under one id.
  const mine = threads.get(w.thread.id), x = w.id ? (mine && askedIn([mine], w.id, w.to)) ?? askedIn(threads.values(), w.id, w.to) : undefined;
  if (w.message) {
    if (x) w.got = { source, asked: both(x.asked, w.got?.asked ?? x.asked) };
    return !!x?.stands;
  }
  // One with no id is known by its own words: another question of the thread may have the same labels ("Yes", "No").
  const alone = !w.id && mine?.state === 'needs' && w.ask !== undefined && mine.ask === w.ask && !(ms(mine.needsAt) > w.to) ? listOf(mine.options) : [];
  const choices = x ? (x.stands || saysMore(x.asked.choices) ? x.asked.choices : []) : alone;
  if (!sameLabels(choices, w.labels)) return false;
  w.got = { source, asked: { choices } };
  return true;
}

const noSource = (): NoSource => ({ count: 0, why: {}, by_day: {}, first: [] });
function lacks(out: NoSource, w: Want, looked: boolean): void {
  const why = NO_SOURCE[looked ? 1 : 0], day = w.at.slice(0, 10) || 'undated';
  out.count++; out.why[why] = (out.why[why] ?? 0) + 1; out.by_day[day] = (out.by_day[day] ?? 0) + 1;
  if (out.first.length < LISTED) out.first.push({ node: w.node, thread: String(w.thread.id), ...(w.message ? { message: w.message } : {}), ...(w.reply ? { reply: w.reply } : {}), ...(w.id ? { ask_id: w.id } : {}), at: w.at });
}

export async function questionsLost(o: QuestionsInput): Promise<{ report: QuestionsReport; questions: QuestionsOf }> {
  const t0 = Date.now(), history = await threadsHistory(o.history ?? WALNUT_HOME), questions: QuestionsOf = {};
  const none = <T,>(of: () => T): Record<QuestionSource, T> => Object.fromEntries(QUESTION_SOURCES.map((s) => [s, of()])) as Record<QuestionSource, T>;
  const out: QuestionsReport = {
    dry_run: true, at: new Date(t0).toISOString(), ms: 0, step: 'questions', nodes: { all: o.nodes.length, to_look_at: 0, unreadable: 0, not_reached: [] },
    picks: { all: 0, with_message: 0, asked_still: 0, no_message: { open: 0, closed: 0 }, answered_twice: 0, found: none(() => ({ whole: 0, labels: 0, words: 0 })), no_source: noSource() },
    labels_only: { all: 0, asked_still: 0, found: none(() => 0), nothing_more: 0, no_source: noSource() },
    picks_unsaid: { all: 0, found: { took: 0, item: 0 }, own_words: 0, no_record: 0 },
    git: history.counts,
  };
  // What every node says of a decision: the one that has its message may not be the one his pick is on.
  const homes = new Map<unknown, string[]>(), has = new Set<string>(), still = new Set<string>(), took = new Map<string, Array<{ at: number; asked: Asked }>>();
  for (const node of o.all) {
    o.stopping();
    try {
      for (const t of threadsOf(await o.stored(node))) {
        if (!isLive(t)) { homes.set(t.id, [...(homes.get(t.id) ?? []), node]); continue; }
        withHeads(t, (h) => { for (const r of repliesIn(h)) { const id = idOf(r.askId); if (id) has.add(id); } return h; });
        for (const id of [idOf(t.askId), idOf(raw(t.reportAsk).id)]) if (id && asksIt(t, id)) still.add(id);
        for (const m of messagesOf(t)) {
          const x = raw(m.took), id = idOf(x.askId);
          if (id && (isStr(x.ask) || Array.isArray(x.options))) took.set(id, [...(took.get(id) ?? []), { at: ms(m.at), asked: { ask_id: id, ...(isStr(x.needsAt) ? { at: x.needsAt } : {}), ...(isStr(x.ask) ? { ask: x.ask } : {}), choices: listOf(x.options) } }]);
        }
      }
    } catch { if (o.nodes.includes(node)) out.nodes.unreadable++; }
    await yieldLoopTurn();
  }

  /** What is gone on one node, his picks by the decision each names. */
  const wantsOf = (node: string, threads: readonly Raw[]): Want[] => {
    const wants: Want[] = [], seen = new Set<string>();
    for (const t of threads.filter(isLive)) {
      const base = { node, thread: t, places: [...new Set([node, [raw(t.movedFrom).task].find(isStr) ?? node, ...(homes.get(t.id) ?? []), ...messagesOf(t).flatMap((m) => homes.get(m.mergedFrom) ?? [])])] };
      for (const m of messagesOf(t).sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
        const id = idOf(raw(m.answers).ask_id);
        if (!id || seen.has(id) || (isRaw(m.delivery) && m.delivery.withdrawn) || !isStr(m.at)) continue;
        seen.add(id); out.picks.all++;
        if (has.has(id)) { out.picks.with_message++; continue; }
        if (still.has(id)) { out.picks.asked_still++; continue; }
        out.picks.no_message[isRaw(t.closed) ? 'closed' : 'open']++;
        const again = messagesOf(t).filter((x) => idOf(raw(x.answers).ask_id) === id && !raw(x.answers).stale && !x.repick && isStr(x.at) && x.at > String(m.at)).map((x) => String(x.at)).sort()[0];
        if (again) out.picks.answered_twice++;
        wants.push({ ...base, id, ...(again ? { until: again } : {}), from: -Infinity, to: ms(m.at), at: m.at, message: String(m.id), labels: [] });
      }
      const questionsOn: Raw[] = [];
      withHeads(t, (h) => { questionsOn.push(...repliesIn(h).filter((r) => r.kind === 'ask' || isStr(r.ask))); return h; });
      for (const r of questionsOn) {
        const labels = labelsOf(r.options), id = idOf(r.askId), item = labels.length ? [] : itemOf(t, r);
        if (r.choices !== undefined || (!labels.length && !item.length)) continue;
        out.labels_only.all++;
        if (id ? still.has(id) : !isRaw(r.acted) && t.state === 'needs' && !isRaw(t.closed)) { out.labels_only.asked_still++; continue; }
        const over = isRaw(r.acted) ? ms(r.acted.at) : NaN;
        wants.push({ reply: refOf(r), ...(isStr(r.ask) ? { ask: r.ask } : {}), ...base, ...(id ? { id } : {}), from: ms(r.at), to: Number.isFinite(over) ? over : ms(t.updatedAt), at: String(r.at ?? ''), labels: labels.length ? labels : item, ...(item.length ? { got: { source: 'item' as const, asked: { choices: item } } } : {}) });
      }
    }
    return wants;
  };

  const itsOf = (node: string, t: Raw): Questions => (questions[node] ??= {})[String(t.id)] ??= { asked: [], choices: [], picks: [] };
  /** His pick on each question of one thread that he settled by a choice and that does not say which one. */
  const picksOf = async (node: string, t: Raw): Promise<void> => {
    const asks: Raw[] = [];
    withHeads(t, (h) => { asks.push(...repliesIn(h).filter((r) => r.kind === 'ask' && (Array.isArray(r.options) || Array.isArray(r.choices) || itemOf(t, r).length > 0))); return h; });
    for (const r of asks) {
      const act = raw(r.acted), kind = Array.isArray(r.options) && r.options.length ? undefined : (['letter', 'choice'] as const).find((k) => isRaw(t[k]) && raw(t[k]).done === true && itsOwn(t, r));
      // A letter's or a Board choice's question had no act at all before 2026-12-26.
      if (act.pick !== undefined || (r.acted === undefined ? !kind : act.how !== 'choice')) continue;
      out.picks_unsaid.all++;
      const id = idOf(r.askId), next = asks.filter((x) => x !== r && idOf(x.askId) === id && String(x.at) > String(r.at)).map((x) => String(x.at)).sort()[0];
      const m = kind ? undefined : saidOn(t, id, { from: r.at, until: next, acted: act.at }), a = kind ? await o.itemAnswer(kind, raw(t[kind])).catch(() => null) : null;
      const its = kind ? storedChoices(r.choices) ?? itemOf(t, r) : [];
      const pick = kind ? pickOn({ ask: isStr(r.ask) ? r.ask : undefined, text: isStr(r.text) ? r.text : '', choices: its }, kind, a ?? {}, isStr(t.reply) ? t.reply : undefined) : m && pickedIn(r as unknown as ThreadReply, m as never), at = kind ? a?.at : m?.at;
      if (pick && isStr(at)) { out.picks_unsaid.found[kind ? 'item' : 'took']++; itsOf(node, t).picks.push({ reply: refOf(r), source: kind ? 'item' : 'took', at, pick, ...(isStr(act.at) ? { acted: act.at } : {}) }); }
      else if (m || a) out.picks_unsaid.own_words++; else out.picks_unsaid.no_record++;
    }
  };

  const due: Array<{ node: string; wants: Want[] }> = [];
  for (const node of o.nodes) {
    o.stopping();
    // Counted unreadable above.
    const threads = await o.stored(node).then(threadsOf, () => []), wants = wantsOf(node, threads);
    for (const t of threads.filter(isLive)) await picksOf(node, t);
    if (wants.length) due.push({ node, wants });
    await yieldLoopTurn();
  }
  out.nodes.to_look_at = due.length;

  for (const [i, { node, wants }] of due.entries()) {
    o.stopping();
    if (Date.now() > o.deadline) { out.nodes.not_reached = due.slice(i).map((d) => d.node); break; }
    history.forget();
    let late = false;
    const open: Array<{ w: Want; left: Version[] }> = [], looked = new Set<Want>(), read = new Map<string, Version[]>();
    /** Every version of the threads of `place` there is. */
    const versionsOf = async (place: string): Promise<Version[]> => {
      const had = read.get(place);
      if (had) return had;
      const its: Version[] = [...o.copies(place).map((c) => ({ at: ms(c.at), source: 'copy' as const, read: () => history.threadsIn(c.file) })), ...(await history.versionsOf(place)).map((v) => ({ at: v.at, source: 'git' as const, read: () => history.threadsAt(place, v.sha) }))];
      read.set(place, its);
      return its;
    };
    for (const w of wants) {
      const from = w.id ? took.get(w.id)?.find((x) => x.at <= w.to && !(x.at < w.from))?.asked : undefined, item = w.message && from ? itemOf(w.thread, from) : [];
      if (!w.got && from && (w.message || sameLabels(from.choices, w.labels))) w.got = { source: 'took', asked: from };
      if (item.length && w.got && !w.got.asked.choices.length) w.got = { source: 'item', asked: { ...w.got.asked, choices: item } };
      if (w.got && (w.reply || (isStr(w.got.asked.at) && isStr(w.got.asked.ask) && w.got.asked.choices.length))) continue;
      const its: Version[] = [], upTo = w.to + COMMIT_LATE_MS;
      // From when it was asked, when that is known, to his pick.
      for (const place of w.places) for (const v of await versionsOf(place)) if (v.at <= upTo && !(v.at < w.from)) its.push(v);
      open.push({ w, left: its.sort((a, b) => b.at - a.at).slice(0, VERSIONS) });
      await yieldLoopTurn();
    }
    // Each version is read once for all that look into it, the newest first.
    for (const v of [...new Set(open.flatMap((x) => x.left))].sort((a, b) => b.at - a.at)) {
      const mine = open.filter((x) => x.left.includes(v));
      if (!mine.length) continue;
      const threads = await v.read();
      for (const x of mine) { looked.add(x.w); if (readFor(x.w, threads, v.source)) x.left = []; }
      await yieldLoopTurn();
      if (Date.now() > o.deadline) { late = true; break; }
    }
    if (late) { out.nodes.not_reached = due.slice(i).map((d) => d.node); break; }
    for (const w of wants) {
      const its = (): Questions => itsOf(node, w.thread);
      if (w.message) {
        if (!w.got) { lacks(out.picks.no_source, w, looked.has(w)); continue; }
        out.picks.found[w.got.source][how(w.got.asked.choices)]++;
        // His newest word on it is the one it holds.
        const m = saidOn(w.thread, w.id, { from: w.at, until: w.until }), { choices } = w.got.asked, pick = m && pickedIn({ choices } as ThreadReply, m as never);
        its().asked.push({ message: w.message, picked_at: isStr(m?.at) ? m.at : w.at, source: w.got.source, asked: w.got.asked, ...(pick ? { pick } : {}) });
      } else if (!w.got) lacks(out.labels_only.no_source, w, looked.has(w));
      // A question that shows no labels of its own has none to be read by: its item's choices say them.
      else if (!saysMore(w.got.asked.choices) && w.got.source !== 'item') out.labels_only.nothing_more++;
      else { out.labels_only.found[w.got.source]++; its().choices.push({ reply: w.reply!, source: w.got.source, choices: w.got.asked.choices }); }
    }
  }
  out.ms = Date.now() - t0;
  return { report: out, questions };
}
