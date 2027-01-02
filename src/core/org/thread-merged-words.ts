/**
 * Words of the node a merge dropped, found (step `merged_words_back` of thread-one-shape-run.ts; put back by thread-merged-back.ts). A merge before
 * 2026-12-26 moved the user's messages to the card that stayed, and left behind, in the card that went, some replies, first posts and answers
 * of the node that now stand nowhere. thread-merged-lost.ts found those under a first post alone, in the versions just before each merge.
 *
 * Read from the last version in which the card that went stands itself: of one look in twelve hours (thread-swept-find.ts), and for a card that came and
 * went between two of these, of the versions written just before its merge (beforeItsMerge), or, its first post alone, from the record of the merge. Of that one come: each reply, each answer no reply
 * says, the node's first post and a question of the card itself, when neither its id stands on any card now nor its words on the card it
 * went into. They go there at their own times, with the card they came from, as read: none asks him anything, for the merge was the end of
 * it. An older summary or description is not put back: the card has its own.
 *
 * The user's own words are only named (`his_nowhere`): a merge took all of them along, so none is expected. What the card says at another time is not put, and named.
 * Ids, times and numbers in the report, never a word.
 */
import { WALNUT_HOME } from '../../constants.js';
import { yieldLoopTurn } from '../task-store-load.js';
import { descriptionOf, earlierNoteOf } from './thread-reply-view.js';
import { hisOwnAct, REPLY_SOURCES, type ReplyAct } from './thread-requests.js';
import type { LostPut } from './thread-merged-back.js';
import type { LostOf } from './thread-merged-lost.js';
import { isRaw, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import { hisOwnWait } from './thread-put-back.js';
import { lacks, lastSeen, nothingStands, readSwept, standsToo, timedKey, type LookInput, type Swept, type SweptFound } from './thread-swept-find.js';
import { PARENT_ID_RE } from './thread-layers-view.js';
import { norm, standsIn } from './thread-text-stands.js';
import { threadsHistory, threadsOf, versionsOfMerge } from './threads-history.js';

const KINDS = ['replies', 'questions', 'answers', 'first_posts'] as const;
type Kind = (typeof KINDS)[number];
export interface MergedWordsReport {
  dry_run: true; at: string; ms: number; step: 'merged_words_back';
  /** Merges into a card that stands: all, those read from the version just before the merge and no look (`by_its_time`), those whose card that went was found in no version, so what they lost is not known (`no_source`; `why` counts them, NO_SOURCE), and those that lost something. `groups`: old names of a group of cards a card answers to: no card went there. */
  merges: { all: number; groups: number; by_its_time: number; no_source: string[]; why: Record<string, number>; /** The version after the one it stood in last cannot be read: nothing of it is put, for it may be no longer so. */ unsure: string[]; with_loss: number; /** Merges into a card that is gone itself: nothing is put, for there is no card to put it on, and no card is made for it. */ into_gone: Array<{ gone: string; into: string }> };
  cards: number; words: Record<Kind, number>; /** Each of them: the card it goes to and the one it came from. */ lost: Array<{ node: string; thread: string; gone: string; kind: Kind; at: string }>;
  /** What another version of a card that went held and the one read does not, and that stands nowhere: named, not put. */ not_in_it: Array<{ gone: string; message: string }>;
  /** Words not put, for the card says the same at another time: a short word may have been said twice, so each is named. `his`: a message of the user. */ same_words: Array<{ gone: string; kind: Kind | 'his'; at: string }>;
  /** Not put, for he had marked it unread again or put it aside himself: it can neither ask him now nor be over by no act of his. */ his_marks: Array<{ gone: string; kind: Kind; at: string }>;
  his_nowhere: Array<{ gone: string; message: string }>; /** On the cards that stand now, messages of the node said to come from a card that went, which its last text before the merge does not have though they are older: how many of all such (`of`) came from an older text of it. Counted only. */ not_its_last: { of: number; messages: Array<{ thread: string; gone: string; reply: string; at: string }> }; git: SweptFound['git']; not_reached: string[]; unreadable: string[];
}
const isStr = (x: unknown): x is string => typeof x === 'string' && !!x.trim();

/** What a message said before it was put in other words. */
const wordingsOf = (m: Raw): unknown[] => (Array.isArray(m.wordings) ? m.wordings.filter(isRaw).flatMap((w) => [w.text, w.ask]) : []);
/** Every text on a card. */
function textsOn(t: Raw): string[] {
  const out: unknown[] = [t.reply, t.ask, descriptionOf(t), earlierNoteOf(t)];
  withHeads(t, (h) => { out.push(h.text, isRaw(h.answer) ? h.answer.text : undefined, ...repliesIn(h).flatMap((r) => [r.text, r.ask, ...wordingsOf(r)]), ...wordingsOf(h)); return h; });
  return out.filter(isStr);
}

/** What the node said on `t`, each as a reply, with the message of his it stood under. */
function saidOn(t: Raw): Array<{ kind: Kind; under?: string; reply: Raw }> {
  const out: Array<{ kind: Kind; under?: string; reply: Raw }> = [], heads: Raw[] = [];
  withHeads(t, (h) => { heads.push(h); return h; });
  const replies = heads.flatMap(repliesIn), says = new Set(replies.flatMap((r) => [r.text, r.ask]).filter(isStr).map(norm));
  for (const h of heads) {
    const under = h !== t.opener && isStr(h.id) ? { under: h.id } : {};
    for (const r of repliesIn(h)) { const text = isStr(r.text) ? r.text : r.ask; if (r.by !== 'human' && isStr(text)) out.push({ kind: r.kind === 'ask' ? 'questions' : 'replies', ...under, reply: { ...r, text } }); }
    if (isRaw(h.answer) && isStr(h.answer.text) && !says.has(norm(h.answer.text))) out.push({ kind: 'answers', ...under, reply: { at: h.answer.at ?? h.at, kind: 'answer', text: h.answer.text, ...(isStr(h.answer.sid) ? { sid: h.answer.sid } : {}) } });
  }
  const post = isRaw(t.opener) ? t.opener : undefined;
  if (post && post.from !== 'chat' && post.by !== 'human' && isStr(post.text) && !says.has(norm(post.text))) out.push({ kind: 'first_posts', reply: { at: post.at ?? t.createdAt, kind: 'update', text: post.text, ...(isStr(post.sid) ? { sid: post.sid } : {}) } });
  if (isStr(t.ask) && !says.has(norm(t.ask))) out.push({ kind: 'questions', reply: { at: t.needsAt ?? t.updatedAt, kind: 'ask', text: t.ask } });
  // As a reader takes one: with where its words came from and when they were filed (thread-requests.ts validReplies).
  return out.filter((x) => isStr(x.reply.at)).map((x) => ({ ...x, reply: { ...x.reply, from: (REPLY_SOURCES as readonly unknown[]).includes(x.reply.from) && x.reply.from !== 'opener' ? x.reply.from : 'answer', filedAt: isStr(x.reply.filedAt) ? x.reply.filedAt : x.reply.at } }));
}

/** What the user said on `t`: his messages, a reply kept as his, and a first post he wrote or that came from his chat. */
function hisOn(t: Raw): Array<{ id?: string; at: string; text: string }> {
  const out: Raw[] = [];
  withHeads(t, (h) => { if (h !== t.opener || h.by === 'human' || h.from === 'chat') out.push(h); out.push(...repliesIn(h).filter((r) => r.by === 'human')); return h; });
  return out.flatMap((m) => (isStr(m.text) ? [{ ...(isStr(m.id) ? { id: m.id } : {}), at: isStr(m.at) ? m.at : '', text: m.text }] : []));
}

/** Why no text of a card that went is taken. `never saved`: a version of the ten minutes before the merge lacks it, so it was opened after that one. `not there`: the last version before the merge lacks it and is older than that. */
const NO_SOURCE = { no_time: 'no time of the merge', no_version: 'no version before the merge', never_saved: 'never saved', not_there: 'the last version before the merge lacks it', unreadable: 'the last version before the merge cannot be read', moved: 'it had moved to another task', merged: 'it had been merged before', not_reached: 'not reached', record: 'only the record of the merge, which has its first post alone' } as const;
type NoSource = keyof typeof NO_SOURCE;
const CLOSE_MS = 10 * 60_000;
interface AsItWas { at: number; node: string; card: Raw }
/** Each of `ids` that a merge at `at` took on `node`, as it stood when it went (threads-history.ts versionsOfMerge); or why there is none. Each version is read once. */
async function beforeItsMerge(o: Pick<LookInput, 'history' | 'deadline' | 'stopping'>, ids: ReadonlyArray<{ id: string; node: string; at?: string }>): Promise<{ found: Map<string, AsItWas>; why: Map<string, NoSource> }> {
  const history = await threadsHistory(o.history ?? WALNUT_HOME), found = new Map<string, AsItWas>(), why = new Map<string, NoSource>();
  const due = new Map<string, Array<{ id: string; upTo: number; of: Array<{ sha: string; at: number }> }>>();
  for (const { id, node, at } of ids) {
    const upTo = Date.parse(at ?? '');
    if (!Number.isFinite(upTo)) { why.set(id, 'no_time'); continue; }
    const of = versionsOfMerge(await history.versionsOf(node), upTo);
    why.set(id, 'no_version');
    due.set(node, [...(due.get(node) ?? []), { id, upTo, of }]);
  }
  for (const [node, its] of due) {
    for (let k = 0; its.some((x) => x.of[k] && !found.has(x.id)); k++) {
      const by = new Map<string, typeof its>();
      for (const x of its) { const v = x.of[k]; if (v && !found.has(x.id)) by.set(v.sha, [...(by.get(v.sha) ?? []), x]); }
      for (const [sha, these] of by) {
        o.stopping();
        if (Date.now() > o.deadline) { for (const { id } of these) why.set(id, 'not_reached'); continue; }
        const there = await history.threadsAt(node, sha);
        for (const { id, upTo, of } of these) {
          const t = there.get(id), { at } = of[k]!;
          if (t && !isRaw(t.mergedInto) && !isRaw(t.movedTo)) { found.set(id, { at, node, card: structuredClone(t) }); why.delete(id); } else if (at <= upTo) why.set(id, history.unreadable(node, sha) ? 'unreadable' : !t ? (upTo - at <= CLOSE_MS ? 'never_saved' : 'not_there') : isRaw(t.movedTo) ? 'moved' : 'merged');
        }
        await yieldLoopTurn();
      }
    }
  }
  return { found, why };
}

export async function mergedWords(o: LookInput & { all: readonly string[]; stored: (node: string) => Promise<unknown> }): Promise<{ report: MergedWordsReport; lost: LostOf }> {
  const t0 = Date.now(), on = nothingStands(), unreadable: string[] = [];
  /** Each card that went, with the one that holds its name now. */
  const into = new Map<string, { node: string; card: Raw }>(), itself = new Set<string>(), groups = new Set<string>(), kept = new Map<string, Raw>(), records = new Map<string, { node: string; at: unknown }>();
  for (const node of o.all) {
    o.stopping();
    try {
      for (const t of threadsOf(await o.stored(node))) {
        standsToo(on, t);
        if (!isRaw(t.mergedInto) && !isRaw(t.movedTo)) itself.add(String(t.id));
        if (isRaw(t.mergedInto)) records.set(String(t.id), { node, at: t.mergedInto.at });
        if (isRaw(t.mergeKept) && isRaw(t.mergeKept.from)) kept.set(String(t.id), { ...t.mergeKept.from, messages: [] });
        if (isRaw(t.mergedInto) || isRaw(t.movedTo) || (o.nodes && !o.nodes.includes(node))) continue;
        for (const id of Array.isArray(t.was) ? t.was.filter(isStr) : []) if (PARENT_ID_RE.test(id)) groups.add(id); else if (id !== t.id) into.set(id, { node, card: t });
      }
    } catch { unreadable.push(node); }
    await yieldLoopTurn();
  }
  // One that stands itself has its words there.
  for (const id of itself) into.delete(id);
  // A card that went may have stood on any task.
  const { nodes: _only, ...everywhere } = o, { seen, git, not_reached } = await lastSeen(everywhere, (id) => into.has(id) || !on.cards.has(id));
  // When it went: as the card that stayed says, or the record of it, or the messages that came along.
  const atOf = (id: string): string | undefined => {
    const { wasBy, messages } = into.get(id)!.card, by = isRaw(wasBy) ? wasBy[id] : undefined;
    return [isRaw(by) ? by.at : undefined, records.get(id)?.at, ...(Array.isArray(messages) ? messages.filter((m) => isRaw(m) && m.mergedFrom === id).map((m) => (m as Raw).mergedAt) : [])].find(isStr);
  };
  // A later version lacked it before it went: what this one says is not its last.
  const older = (id: string, gone: number): boolean => gone < Date.parse(atOf(id) ?? '');
  const stood: Swept[] = [...seen].flatMap(([id, { card }]) => (into.has(id) && card && !card.unsure && !older(id, card.gone) ? [{ id, node: card.node, sha: card.sha, at: card.at, gone: card.gone, closed: '' }] : []));
  const texts = await readSwept(stood, o.history), lost: LostOf = {};
  const missed = [...into.keys()].filter((id) => !texts.has(id) && !seen.get(id)?.card?.unsure);
  const { found, why } = await beforeItsMerge(o, missed.map((id) => ({ id, node: records.get(id)?.node ?? into.get(id)!.node, at: atOf(id) })));
  for (const id of missed) {
    const was = found.get(id), card = was?.card ?? kept.get(id), at = was?.at ?? Date.parse(atOf(id) ?? '');
    if (!card) continue;
    // The record of a merge kept the card without its messages: its first post comes from there, and what else it lost is not known.
    if (!was) why.set(id, 'record');
    texts.set(id, card);
    stood.push({ id, node: was?.node ?? into.get(id)!.node, sha: '', at: Number.isFinite(at) ? at : t0, gone: Date.parse(atOf(id) ?? '') || t0, closed: '' });
  }
  const report: MergedWordsReport = {
    dry_run: true, at: new Date(t0).toISOString(), ms: 0, step: 'merged_words_back', merges: { all: into.size, groups: groups.size, by_its_time: found.size, no_source: [...why.keys()].sort(), why: {}, unsure: [...into.keys()].filter((id) => !!seen.get(id)?.card?.unsure), into_gone: [...seen].flatMap(([id, { last }]) => (!into.has(id) && last.into !== undefined && !on.cards.has(last.into) && !on.was.has(last.into) ? [{ gone: id, into: last.into }] : [])).sort((a, b) => (a.gone < b.gone ? -1 : 1)), with_loss: 0 },
    cards: 0, words: Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<Kind, number>, lost: [], not_in_it: [], same_words: [], his_marks: [], his_nowhere: [], not_its_last: { of: 0, messages: [] }, git, not_reached, unreadable,
  };
  for (const k of why.values()) report.merges.why[NO_SOURCE[k]] = (report.merges.why[NO_SOURCE[k]] ?? 0) + 1;
  const held = new Map<Raw, string[]>(), given = new Set<string>();
  for (const s of stood) {
    const t = texts.get(s.id), to = into.get(s.id)!;
    await yieldLoopTurn();
    if (!t) continue;
    const here = held.get(to.card) ?? held.set(to.card, textsOn(to.card)).get(to.card)!;
    const merged_at = atOf(s.id) ?? new Date(s.gone).toISOString(), first = isRaw(t.opener) && isStr(t.opener.id) ? { first: t.opener.id } : {};
const stands = (id: unknown, at: unknown, text: string): boolean => { const k = isStr(at) ? timedKey({ at, text }) : undefined; return (isStr(id) && on.messages.has(id)) || (!!k && (on.words.has(k) || given.has(k))); };
    for (const m of hisOn(t)) {
      if (stands(m.id, m.at, m.text)) continue;
      if (here.some((x) => standsIn(m.text, x))) report.same_words.push({ gone: s.id, kind: 'his', at: m.at }); else report.his_nowhere.push({ gone: s.id, message: m.id ?? `at ${m.at}` });
    }
    const had = new Set<unknown>(), says: string[] = textsOn(t);
    withHeads(t, (h) => { for (const r of repliesIn(h)) had.add(r.id); return h; });
    withHeads(to.card, (h) => {
      for (const r of repliesIn(h)) {
        if (!isRaw(r.was) || r.was.thread !== s.id || r.by === 'human') continue;
        report.not_its_last.of++;
        const at = isStr(r.filedAt) ? r.filedAt : String(r.at);
        if (Date.parse(at) < s.at && !(r.id !== undefined && had.has(r.id)) && !says.some((x) => isStr(r.text) && standsIn(r.text, x))) report.not_its_last.messages.push({ thread: String(to.card.id), gone: s.id, reply: String(r.id), at: String(r.at) });
      }
      return h;
    });
    const looked = seen.get(s.id);
    if (looked?.card) report.not_in_it.push(...lacks(looked, (name) => on.messages.has(name), (key) => on.words.has(key)).flatMap(({ message, kind }) => (kind === 'mark' ? [] : [{ gone: s.id, message }])));
    const put: LostPut[] = [];
    for (const { kind, under, reply } of saidOn(t)) {
      const text = reply.text as string, at = String(reply.at);
      if (stands(reply.id, at, text)) continue;
      if (here.some((x) => standsIn(text, x))) { report.same_words.push({ gone: s.id, kind, at }); continue; }
      if (hisOwnWait(reply)) { report.his_marks.push({ gone: s.id, kind, at }); continue; }
      const his = isRaw(reply.acted) && hisOwnAct(reply.acted.how as ReplyAct);
      // What he never acted on comes back over, by no press of his (thread-put-back.ts). `acted` here is only so that the dry run counts it as read.
      put.push({ gone: s.id, ...first, ...(under ? { under } : {}), merged_at, source: s.sha || found.has(s.id) ? 'git' : 'record', version_at: new Date(s.at).toISOString(), ...(his ? {} : { over: true as const }), reply });
      report.words[kind]++;
      report.lost.push({ node: to.node, thread: String(to.card.id), gone: s.id, kind, at });
      // Two cards that said the same give it once.
      here.push(text); given.add(timedKey({ at, text })!);
    }
    if (!put.length) continue;
    report.merges.with_loss++;
    const its = (lost[to.node] ??= {})[String(to.card.id)] ??= { put: [], acts: [] };
    its.put.push(...put);
  }
  report.cards = Object.values(lost).reduce((n, x) => n + Object.keys(x).length, 0);
  report.ms = Date.now() - t0;
  return { report, lost };
}
