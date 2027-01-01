/**
 * Older threads brought to today's shape, once, for the whole store (thread-one-shape-run.ts runs it). It is one full
 * migration: every `working` message present becomes Acknowledged, so none is left that needs a press. Pure.
 *
 * Step `told`: a message the store calls `working` becomes an update that only tells, acknowledged at its own time
 * (thread-requests.ts saysAsKept). Its words stay to the letter, and nothing else on the thread changes with it.
 *
 * The STORED thread is what is written, with only those fields of those messages put anew: a reader leaves out what it
 * cannot take (a message with no time, a kind it does not know), and that must not go with the write.
 *
 * What the user has to read stays the same, to the message: the migrated words only tell, so they must not turn up as
 * unread. A thread adds up when every number but `working` and every other stored field is as it was.
 */
import { requestsStand } from './requests-stand.js';
import { messageStatus, statusItemsOf, type Status5Thread } from './thread-status5.js';
import type { OrgThread } from './threads-model.js';

export const COUNTED = ['threads', 'messages', 'characters', 'unread', 'decisions', 'unanswered', 'requests_wip', 'working'] as const;
export type ShapeCounts = Record<(typeof COUNTED)[number], number>;
export const NO_COUNTS: Readonly<ShapeCounts> = { threads: 0, messages: 0, characters: 0, unread: 0, decisions: 0, unanswered: 0, requests_wip: 0, working: 0 };
export const added = (a: ShapeCounts, b: ShapeCounts): ShapeCounts => Object.fromEntries(COUNTED.map((k) => [k, a[k] + b[k]])) as ShapeCounts;

export type Raw = Record<string, unknown>;
export const isRaw = (x: unknown): x is Raw => !!x && typeof x === 'object' && !Array.isArray(x);
type Head = { replies?: unknown; answer?: { text?: string; at?: string }; text?: string; at?: string; readAt?: string };
export const headsOf = (t: unknown): Head[] => { const x = t as { opener?: unknown; messages?: readonly unknown[] } | null; return [x?.opener, ...(Array.isArray(x?.messages) ? x.messages : [])].filter((h): h is Head => !!h && typeof h === 'object'); };
/** A thread's messages of the node as the store holds them, whatever build wrote them. */
export const storedReplies = (t: unknown): Raw[] => headsOf(t).flatMap((h) => (Array.isArray(h.replies) ? h.replies as Raw[] : [])).filter((r) => !!r && typeof r === 'object');

/** The texts of a list of what a question said before (ask-wordings.ts): stored, so counted. */
const earlier = (x: unknown): unknown[] => (Array.isArray(x) ? x.flatMap((w) => (isRaw(w) ? [w.text, w.ask] : [])) : []);

/**
 * One thread in numbers: the texts the store holds on it (`kept`), read by nobody, so what no reader takes is counted
 * too; and what it asks of him at `now` (an open one), as a reader takes it (`t`, none when none does).
 */
export function countThread(kept: unknown, t: OrgThread | undefined, now: number): ShapeCounts {
  const heads = headsOf(kept), replies = storedReplies(kept), top = (kept ?? {}) as Raw;
  const texts = [...heads.flatMap((h) => [h.text, h.answer?.text]), ...replies.flatMap((r) => [r.text, r.ask, ...earlier(r.wordings)]), top.reply, top.description, top.ask];
  const items = !t || t.closed ? [] : statusItemsOf(t as unknown as Status5Thread);
  const said = (s: string): number => items.filter((x) => x.item.author === 'node' && messageStatus(x.item, now) === s).length;
  return {
    threads: 1, messages: heads.length + replies.length, characters: texts.reduce<number>((n, x) => n + (typeof x === 'string' ? x.length : 0), 0),
    unread: said('read'), decisions: said('decide'), unanswered: items.filter((x) => 'owed' in x && !!x.owed).length,
    requests_wip: !t || t.closed ? 0 : requestsStand(t, now).filter((r) => r.says === 'wip').length,
    working: replies.filter((r) => r.kind === 'working').length,
  };
}

/** How a message of the node is named in the answer and found again: its id, else its place in its thread. */
export const refOf = (r: { id?: unknown; name?: unknown; from?: unknown } | undefined): string => String((r?.from === 'opener' ? undefined : r?.id) ?? r?.name);
/** `r` is as the change left it (`m`): the first post's copy also where a write since gave it the post's own id (thread-message-fields.ts copyNamed), which is no change of it, nor is the Request it is in, which every write of its card says anew (request-records.ts). */
export function asLeft(r: Raw, m: Raw): boolean {
  const { in: _r, ...is } = r, { in: _m, ...left } = m;
  return same(is, left) || (r.from === 'opener' && m.from === 'opener' && m.id === undefined && same({ ...is, id: undefined }, { ...left, id: undefined }));
}
/** A stored thread with each of its heads (the first post, his messages) as `f` gives it. */
export const withHeads = (t: Raw, f: (h: Raw) => Raw): Raw => ({
  ...t, ...(isRaw(t.opener) ? { opener: f(t.opener) } : {}), ...(Array.isArray(t.messages) ? { messages: t.messages.map((m: unknown) => (isRaw(m) ? f(m) : m)) } : {}),
});

/** Two messages of the node made one: `gone`, under his message `from`, into `into`, under `head`. `unread`: words he had not read, read with the decision that waits. */
export interface Joined { head: unknown; into: string; from: unknown; gone: string; unread: boolean; /** A question put twice. */ question?: true }

/** `kept`, a thread as the store holds it, in today's shape: with only what its messages say put anew, every other field, one no reader takes too, being the stored one. `changes`: it says anything `kept` did not. */
export function shaped(kept: unknown): { made: Raw; changes: boolean } {
  let changes = false;
  const reply = (r: unknown): unknown => {
    if (!isRaw(r) || r.kind !== 'working') return r;
    changes = true;
    const { kind: _kind, told: _told, acted, ...rest } = r;
    const act = acted ?? (typeof r.at === 'string' ? { at: r.at, how: 'told' } : undefined);
    return { ...rest, kind: 'update', told: true, ...(act !== undefined ? { acted: act } : {}) };
  };
  const made = withHeads(kept as Raw, (h) => (Array.isArray(h.replies) ? { ...h, replies: h.replies.map(reply) } : h));
  return { made, changes };
}

/** Which message words kept outside one are (which-message.ts) is said anew at the end of every write: no change of a step, and never a field of its own here. */
const sorted = (x: unknown): unknown => (Array.isArray(x) ? x.map(sorted) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).filter((k) => k !== 'whichMessage').sort().map((k) => [k, sorted((x as Raw)[k])])) : x);
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

const headsBy = (x: Raw): Map<unknown, Raw> => { const out = new Map<unknown, Raw>(); withHeads(x, (h) => { out.set(h.id ?? null, h); return h; }); return out; };
/** What holds the messages, each put back by itself, and the number the next one gets, which never goes back. */
const NOT_FIELDS: ReadonlySet<string> = new Set(['opener', 'messages', 'replies', 'nextN', 'whichMessage']);
/** What the replies under his message hang on: the Request's number, and the mark that its answer is one of them. Without these the next write files that message anew and drops the replies. */
const HELD_BY = ['req', 'reqNode', 'round', 'answerFiled'];
/** The fields of a thread or of a message that are otherwise in `to` than in `from`. */
const fieldsMoved = (from: Raw, to: Raw): string[] => [...new Set([...Object.keys(from), ...Object.keys(to)])].filter((k) => !NOT_FIELDS.has(k) && !same(from[k], to[k]));
/** `x` with the fields `ks` as `to` has them: one it has not is gone. */
const putFields = (x: Raw, to: Raw, ks: readonly string[]): Raw => ({ ...Object.fromEntries(Object.entries(x).filter(([k]) => !ks.includes(k))), ...Object.fromEntries(ks.filter((k) => to[k] !== undefined).map((k) => [k, to[k]])) });

/** The stored thread `kept` with what a rule changed on it as read (`from` into `to`): the fields that rule moved, of the thread, his messages and the node's, and nothing a reader makes of the rest. */
export function movedAs(kept: Raw, from: Raw, to: Raw): Raw {
  const [was, is] = [headsBy(from), headsBy(to)], one = (x: Raw, a: Raw | undefined, b: Raw | undefined): Raw => (a && b ? putFields(x, b, fieldsMoved(a, b)) : x);
  return withHeads(one(kept, from, to), (h) => {
    const [a, b] = [was.get(h.id ?? null), is.get(h.id ?? null)];
    if (!a || !b) return h;
    const by = (x: Raw) => new Map(repliesIn(x).map((r) => [refOf(r), r])), [mine, theirs] = [by(a), by(b)];
    return { ...one(h, a, b), ...(Array.isArray(h.replies) ? { replies: h.replies.map((r: unknown) => (isRaw(r) ? one(r, mine.get(refOf(r)), theirs.get(refOf(r))) : r)) } : {}) };
  });
}

/** Something that does not add up, in fixed words and numbers, never one of the thread's. */
export interface ShapeFault { what: string; before?: number; after?: number }

/** What does not add up between a thread as stored (`kept`) and as it is to be stored (`made`). */
export function faultsOf(kept: unknown, made: Raw, before: ShapeCounts, now: ShapeCounts): ShapeFault[] {
  const want: ShapeCounts = { ...before, working: 0 };
  const out: ShapeFault[] = COUNTED.filter((k) => now[k] !== want[k]).map((k) => ({ what: k, before: before[k], after: now[k] }));
  const bare = (t: unknown): Raw => withHeads(t as Raw, ({ replies, ...h }) => (Array.isArray(replies) ? h : { ...h, replies }));
  if (!same(bare(kept), bare(made))) out.push({ what: 'a field of the thread' });
  const was = storedReplies(kept), is = storedReplies(made);
  if (was.length !== is.length) return [...out, { what: 'messages of the node', before: was.length, after: is.length }];
  const told = new Set<string>();
  was.forEach((r, i) => {
    const { kind, told: mark, acted, ...rest } = r, { kind: kindNow, told: markNow, acted: actNow, ...restNow } = is[i]!;
    if (!same(rest, restNow)) told.add('a field of a message');
    if (kind !== 'working') { if (!same([kind, mark, acted], [kindNow, markNow, actNow])) told.add('a message that was not working'); return; }
    if (kindNow !== 'update' || markNow !== true) told.add('what a message says');
    if (!same(actNow, acted ?? (typeof r.at === 'string' ? { at: r.at, how: 'told' } : undefined))) told.add('the act on a message');
  });
  return [...out, ...[...told].map((what) => ({ what }))];
}

/**
 * The stored thread `t` with what the change did taken back: each message of the node that still is as the change left it
 * (`made`) is what it was before (`was`), the two it was `joined` of included, and one the change put there goes; one written on since stays, and so does all that is new. So is each other field of his message that the change moved, and of the thread while nobody wrote on it since;
 * but for the number and the marks the change gave a message of his that something written since stands under: without them the next write would lose the agent's new answer.
 */
export function takenBack(t: Raw, was: Raw, made: Raw, joined: readonly Joined[] = []): { thread: Raw; back: number; kept: number } {
  const byPlace = (x: Raw): Map<string, Raw> => { const out = new Map<string, Raw>(); withHeads(x, (h) => { for (const r of repliesIn(h)) out.set(placeOf(h.id, r), r); return h; }); return out; };
  const old = byPlace(was), left = byPlace(made), is = byPlace(t), bare = new Set<unknown>();
  withHeads(was, (h) => { if (!Array.isArray(h.replies)) bare.add(h.id ?? null); return h; });
  // The words that went into another message come back where they stood, but for one written on since: it holds them.
  // A run cut short before its write took none away: what is still there comes back to nobody twice.
  const away = joined.filter((j) => !is.has(JSON.stringify([j.from ?? null, j.gone])));
  const stays = (x: ReadonlyMap<string, Raw>, j: Joined): Raw | undefined => x.get(JSON.stringify([j.head ?? null, j.into]));
  const free = away.filter((j) => { const [now, m] = [stays(is, j), stays(left, j)]; return !!now && !!m && asLeft(now, m); });
  // One that stays as it was stored tells of no change itself, so its copy that does not come back is told here.
  let back = free.length, kept = away.filter((j) => !free.includes(j) && same(stays(old, j), stays(left, j))).length;
  const oldHeads = headsBy(was), leftHeads = headsBy(made);
  // Its other fields, his message's and the thread's own: each that is as the change left it, as it was.
  const fields = (h: Raw, o: Raw | undefined, m: Raw | undefined): Raw => {
    const moved = o && m ? fieldsMoved(o, m) : [], mine = moved.filter((k) => same(h[k], m![k]));
    if (mine.length) back++; else if (moved.some((k) => !same(h[k], o![k]))) kept++;
    return mine.length ? putFields(h, o!, mine) : h;
  };
  // The thread's own say where it stands: once anybody wrote on it, that is the newer write's to say.
  const own = same(t.updatedAt, made.updatedAt) ? fields(t, was, made) : t;
  if (own === t && fieldsMoved(was, made).length) kept++;
  const backOn = (now: Raw): Raw => {
    const h = fields(now, oldHeads.get(now.id ?? null), leftHeads.get(now.id ?? null));
    // The only reply of a message may have gone to another: that message has none left, and gets it back.
    if (!Array.isArray(h.replies) && !free.some((j) => j.from === h.id)) return h;
    const replies: unknown[] = (Array.isArray(h.replies) ? h.replies : []).flatMap((r: unknown): unknown[] => {
      if (!isRaw(r)) return [r];
      const [o, m] = [old, left].map((x) => x.get(placeOf(h.id, r)));
      // A summary's words go only while the summary still says them: once a newer one stands there, this message is all that does.
      // One only moved here goes back whatever the summary says now: its words come back where they stood.
      const alone = (): boolean => !free.some((j) => j.head === h.id && j.into === j.gone && j.into === refOf(r)) && r.from === 'summary' && r.at === made.replyAt && !same(t.reply, made.reply);
      if (m && !o) { if (asLeft(r, m) && !alone()) { back++; return []; } kept++; return [r]; }
      if (!o || !m || same(o, m)) return [r];
      if (asLeft(r, m)) { back++; return [o]; }
      if (!same(r, o)) kept++;
      return [r];
    });
    const order = [...old.values()];
    for (const j of free) if (j.from === h.id) {
      const words = old.get(JSON.stringify([h.id ?? null, j.gone]))!, before = order.slice(0, order.indexOf(words));
      replies.splice(replies.reduce<number>((n, r, i) => (isRaw(r) && before.includes(old.get(placeOf(h.id, r))!) ? i + 1 : n), 0), 0, words);
    }
    if (!replies.length && bare.has(h.id ?? null)) { const { replies: _none, ...rest } = h as Raw; return rest; }
    return { ...h, replies };
  };
  const thread = withHeads(own, (now) => {
    const h = backOn(now), gone = HELD_BY.filter((k) => now[k] !== undefined && h[k] === undefined);
    return gone.length && repliesIn(h).some((r) => !same(old.get(placeOf(h.id, r)), r)) ? putFields(h, now, gone) : h;
  });
  return { thread, back, kept };
}
export const repliesIn = (h: Raw): Raw[] => (Array.isArray(h.replies) ? h.replies.filter(isRaw) : []);
/** A message of the node by where it stands: his message (or the first post) over it, and its own name there. */
const placeOf = (head: unknown, r: Raw): string => JSON.stringify([head ?? null, refOf(r)]);
