/**
 * What a merge, its note or a move of messages changed of the thread they went into, kept so it can be
 * taken back: per field its value before and a signature of what the change left (KeptField), and the one
 * rule that takes such a change off (takeStepOff).
 *
 * The changes a thread holds are steps on it, oldest first (keptSteps): a merge, the note of what it leaves
 * open, a message moved in. Taking one off gives each field its value before while it still reads as that
 * step left it. A field a later step wrote over is not touched now: that step remembers the value before
 * this one instead, and one this step cannot give back yet (its summary goes back whole or not at all) is
 * handed to the later step that holds the summary. So the steps come off in any order, and with the last
 * one the thread reads as it did before the first.
 *
 * A long text is kept as an edit of what the step left (KeptField `edit`): how much of its start and end is
 * the same, and the part that is not. A merge that adds a note to a summary keeps a few characters, not the
 * whole summary again (190 merges into one thread kept 73 MB). It is read back from the thread's text of
 * today through the steps after it; when something else was written since, it never goes back, so nothing
 * is lost.
 *
 * On disk a summary or a reply with such an edit stands in a map of its own beside `into` (`edits`, asStored),
 * whole: a version that does not know the map drops it, and then the change never touches those fields. In
 * `into` it would lose the edit alone, and a field with no `was` reads as one that was not there before.
 * Pure; no store import.
 */
import crypto from 'node:crypto';
import type { KeptField, OrgThread } from './thread-types.js';
import type { ThreadMessage } from './thread-message-types.js';
import { waitsForAnswer } from './thread-answer-facts.js';

type Fields = Record<string, unknown>;
type Kept = Record<string, KeptField>;

/** Fields that go back by a rule of their own, or never (thread-unmerge.ts, thread-home.ts). */
const OWN_RULE: ReadonlySet<string> = new Set(['id', 'messages', 'updatedAt', 'by', 'was', 'wasBy', 'splitFrom', 'tookIn', 'reqs']);

/** The fields that are one summary: its words, their time and writer, its parts, its note, its latest line. They go back together or not at all. */
export const SUMMARY_FIELDS: ReadonlySet<string> = new Set([
  'reply', 'replyAt', 'reply_by', 'reply_sid', 'reply_host', 'last', 'whichMessage', 'replyIs', 'replyWhole', 'replyEarlier', 'replyKey', 'seenNote', 'replyJoined', 'reportSaid',
  'latest', 'latest_at', 'latestSaid', 'latestCut', 'wordsOver', 'lineReplyAt', 'compact',
]);

/** The summary's writer: the store keeps no session without its writer, nor a host without its session, so they stay with one step. */
const WRITER = ['reply_by', 'reply_sid', 'reply_host'];

/** `v` as JSON with every object's keys in order, so a value reads the same after a round trip through the store. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => (v as Fields)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable((v as Fields)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/** The signature of a field's value; a field that is not there has its own. Pure. */
export function keptSig(v: unknown): string {
  return v === undefined ? '-' : crypto.createHash('sha1').update(stable(v)).digest('hex').slice(0, 16);
}

/** A text shorter than this is kept whole. */
const EDIT_FROM = 200;

/** The value `was` of a field that reads `after` now, as a step keeps it. `left`: the signature of `after`, when known. Pure. */
export function keptField(was: unknown, after: unknown, left = keptSig(after), sig?: string): KeptField {
  if (typeof was === 'string' && typeof after === 'string' && was.length >= EDIT_FROM) {
    const most = Math.min(was.length, after.length);
    let head = 0, tail = 0;
    while (head < most && was.charCodeAt(head) === after.charCodeAt(head)) head++;
    while (tail < most - head && was.charCodeAt(was.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++;
    const text = was.slice(head, was.length - tail);
    if (text.length * 2 < was.length) return { edit: { head, tail, text, sig: sig ?? keptSig(was) }, left };
  }
  return { ...(was !== undefined ? { was } : {}), left };
}

/** The fields a step keeps, as its record holds them: `edits` has those of a summary (its state too) or a reply with a text kept as an edit. */
export interface StoredFields { into: Kept; edits?: Kept }

/** The fields that go back together: a summary with its state, one reply's; else the field alone. */
const groupOf = (k: string): string => (k === 'state' || SUMMARY_FIELDS.has(k) ? 'summary' : k.startsWith(REPLY) ? k.split('/')[1]! : k);

/** `fields` of a step as its record holds them (StoredFields). Pure. */
export function asStored(fields: Kept): StoredFields {
  const all = Object.entries(fields), apart = new Set(all.flatMap(([k, f]) => (f.edit ? [groupOf(k)] : [])));
  if (!apart.size) return { into: fields };
  return { into: Object.fromEntries(all.filter(([k]) => !apart.has(groupOf(k)))), edits: Object.fromEntries(all.filter(([k]) => apart.has(groupOf(k)))) };
}
/** The fields a step keeps, read off its record. Pure. */
export const fieldsKept = (x: Partial<StoredFields> | undefined): Kept => (x?.edits ? { ...x.into, ...x.edits } : x?.into ?? {});
/** `x` with `fields` for what its step keeps. Pure. */
export function withFields<X extends Partial<StoredFields>>(x: X, fields: Kept): X & StoredFields {
  const { edits: _old, ...rest } = x;
  return { ...rest, ...asStored(fields) } as X & StoredFields;
}

/** The fields that read otherwise on `after` than on `before`, as a step keeps them. Pure. */
export function changedFields(before: OrgThread, after: OrgThread): Kept {
  const out: Kept = {};
  const [a, b] = [before as unknown as Fields, after as unknown as Fields];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (OWN_RULE.has(k) || a[k] === b[k]) continue;
    const [was, left] = [keptSig(a[k]), keptSig(b[k])];
    if (was !== left) out[k] = keptField(a[k], b[k], left, was);
  }
  return out;
}

type Reply = Fields & { id?: string };
type Holder = { replies?: Reply[] };
const holdersOf = (t: OrgThread): Holder[] => [...(t.opener ? [t.opener as Holder] : []), ...(t.messages as Holder[])];

/** The words of a reply that a note changed in place (a decision that says what is left with it) are kept as fields of the thread, by the reply's id. */
const REPLY = 'reply/';
/** Of the fields a note changed, those of replies: they hold on whichever thread the replies are. Pure. */
export const replyFieldsOf = (of: Kept): Kept => Object.fromEntries(Object.entries(of).filter(([k]) => k.startsWith(REPLY)));
/** What a reply keeps whatever its words are: its place, and what he did on it. */
const REPLY_OWN: ReadonlySet<string> = new Set(['id', 'name', 'n', 'was', 'acted', 'replyTo', 'in']);

/** The replies that say otherwise on `after` than on `before`, as fields of the thread. Pure. */
export function changedReplies(before: OrgThread, after: OrgThread): Kept {
  const had = new Map(holdersOf(before).flatMap((h) => (h.replies ?? []).flatMap((r) => (r.id ? [[r.id, r] as const] : []))));
  const out: Kept = {};
  for (const r of holdersOf(after).flatMap((h) => h.replies ?? [])) {
    const was = r.id ? had.get(r.id) : undefined;
    if (!was || was === r) continue;
    for (const k of new Set([...Object.keys(was), ...Object.keys(r)])) if (!REPLY_OWN.has(k) && keptSig(was[k]) !== keptSig(r[k])) out[`${REPLY}${r.id}/${k}`] = keptField(was[k], r[k]);
  }
  return out;
}

/** `t` with the reply fields `keys` name beside its own. */
function withReplyFields(t: OrgThread, keys: readonly string[]): Fields {
  const mine = keys.filter((k) => k.startsWith(REPLY));
  if (!mine.length) return t as unknown as Fields;
  const byId = new Map(holdersOf(t).flatMap((h) => (h.replies ?? []).flatMap((r) => (r.id ? [[r.id, r] as const] : []))));
  return { ...t, ...Object.fromEntries(mine.flatMap((k) => { const [, id, field] = k.split('/'); const r = byId.get(id!); return r && r[field!] !== undefined ? [[k, r[field!]]] : []; })) };
}

/** The thread of `view` (withReplyFields), each reply field where it belongs again. */
function fromReplyFields(view: Fields, keys: readonly string[]): OrgThread {
  const mine = keys.filter((k) => k.startsWith(REPLY));
  if (!mine.length) return view as unknown as OrgThread;
  const next = Object.fromEntries(Object.entries(view).filter(([k]) => !k.startsWith(REPLY))) as unknown as OrgThread;
  const byId = new Map<string, Fields>();
  for (const k of mine) { const [, id, field] = k.split('/'); byId.set(id!, { ...byId.get(id!), [field!]: view[k] }); }
  const fix = <H extends object>(h: H): H => {
    const replies = (h as Holder).replies;
    if (!replies?.some((r) => r.id && byId.has(r.id))) return h;
    return { ...h, replies: replies.map((r) => (r.id && byId.has(r.id) ? Object.fromEntries(Object.entries({ ...r, ...byId.get(r.id) }).filter(([, v]) => v !== undefined)) : r)) };
  };
  return { ...next, messages: next.messages.map(fix), ...(next.opener ? { opener: fix(next.opener) } : {}) };
}

/** `h` (a message, a first post) with its replies' words as the reply fields `kept` say they were, each while it still reads as the note left it. Pure. */
export function repliesAsBefore<H extends object>(h: H, kept: Kept): H {
  const replies = (h as Holder).replies;
  if (!replies?.length) return h;
  let changed = false;
  const next = replies.map((r) => {
    let out = r;
    for (const [key, f] of Object.entries(kept)) {
      const [, id, k] = key.split('/');
      if (!r.id || id !== r.id || keptSig(r[k!]) !== f.left) continue;
      const v = r[k!], was = f.edit ? (v as string).slice(0, f.edit.head) + f.edit.text + (v as string).slice((v as string).length - f.edit.tail) : f.was;
      out = { ...out, [k!]: was };
      if (was === undefined) delete out[k!];
      changed = true;
    }
    return out;
  });
  return changed ? { ...h, replies: next } : h;
}
/** The replies the reply fields `kept` are of. Pure. */
export const replyIdsOf = (kept: Kept): Set<string> => new Set(Object.keys(kept).flatMap((k) => (k.startsWith(REPLY) ? [k.split('/')[1]!] : [])));

type Said = { from?: string; at?: string; text?: string };
const OF_THREAD = new Set(['summary', 'ask']);
/** Two replies that are one word of the thread itself (its summary, its question), filed twice; a note may have been written under it in one of them. Pure. */
export const sameThreadWord = (a: Said, b: Said): boolean =>
  OF_THREAD.has(a.from ?? '') && OF_THREAD.has(b.from ?? '') && a.at === b.at && !!a.text && !!b.text && (a.text.startsWith(b.text) || b.text.startsWith(a.text));

/** One change of a thread that can be taken off it. `key` names it; `put`: that change with `fields` for its own. */
export interface KeptStep {
  key: string;
  at: string;
  fields: Kept;
  /** Whether this change brought that message here. */
  brought: (m: ThreadMessage) => boolean;
}

const mergeKey = (id: string): string => `merge:${id}`;
const noteKey = (id: string): string => `note:${id}`;
const takeKey = (k: { id: string; at: string; messages: readonly string[] }): string => `take:${k.id}:${k.at}:${k.messages[0] ?? ''}`;
export const stepKeys = { merge: mergeKey, note: noteKey, take: takeKey };

/** The changes `id` holds among `threads`, oldest first; a merge comes before its own note. Pure. */
export function keptSteps(threads: readonly OrgThread[], id: string): KeptStep[] {
  const out: KeptStep[] = [];
  for (const t of threads) {
    if (t.closed && t.mergeKept && t.mergedInto?.id === id && !t.mergedInto.task) {
      const on = t.mergeKept.on;
      out.push({ key: mergeKey(t.id), at: on ?? t.mergedInto.at, fields: fieldsKept(t.mergeKept), brought: (m) => m.mergedFrom === t.id });
      if (t.mergeKept.note) out.push({ key: noteKey(t.id), at: on ?? t.mergeKept.note.at, fields: fieldsKept(t.mergeKept.note), brought: () => false });
    }
    if (t.id === id) for (const k of t.tookIn ?? []) out.push({ key: takeKey(k), at: k.at, fields: fieldsKept(k), brought: (m) => k.messages.includes(m.id) });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** `threads` with the steps of `id` holding the fields `steps` gives them. Pure. */
export function withKeptSteps(threads: readonly OrgThread[], id: string, steps: ReadonlyMap<string, Kept>): OrgThread[] {
  if (!steps.size) return [...threads];
  return threads.map((t) => {
    let next = t;
    const [merge, note] = [steps.get(mergeKey(t.id)), steps.get(noteKey(t.id))];
    if (next.mergeKept && next.mergedInto?.id === id && (merge || note)) {
      const kept = next.mergeKept;
      next = { ...next, mergeKept: { ...(merge ? withFields(kept, merge) : kept), ...(note && kept.note ? { note: withFields(kept.note, note) } : {}) } };
    }
    if (t.id === id && t.tookIn?.some((k) => steps.has(takeKey(k)))) next = { ...next, tookIn: t.tookIn.map((k) => { const fields = steps.get(takeKey(k)); return fields ? withFields(k, fields) : k; }) };
    return next;
  });
}

/** What a field read before and after a step, whole; `lost`: it cannot be read back, and never goes back either. */
interface Read { was: unknown; wasSig: string; after: unknown; lost?: true }

/** The fields of the steps from the newest down to `upTo`, read whole from the thread as it is now. */
function readSteps(t: Fields, steps: readonly KeptStep[], upTo: number): Map<string, Read>[] {
  const now = new Map<string, { v: unknown; sig: string; lost?: true }>();
  const out: Map<string, Read>[] = steps.map(() => new Map());
  for (let i = steps.length - 1; i >= upTo; i--) for (const [k, f] of Object.entries(steps[i]!.fields)) {
    const v = t[k];
    const after = now.get(k) ?? { v, sig: keptSig(v) };
    const text = !after.lost && after.sig === f.left && typeof after.v === 'string' ? after.v : undefined;
    const lost = !!f.edit && text === undefined;
    const was = !f.edit ? f.was : lost ? undefined : text!.slice(0, f.edit.head) + f.edit.text + text!.slice(text!.length - f.edit.tail);
    const wasSig = f.edit?.sig ?? keptSig(f.was);
    out[i]!.set(k, { was, wasSig, after: after.sig === f.left ? after.v : undefined, ...(lost || after.sig !== f.left ? { lost: true as const } : {}) });
    now.set(k, { v: was, sig: wasSig, ...(lost ? { lost: true as const } : {}) });
  }
  return out;
}

export interface StepOff {
  /** The fields of the thread that came with the step (a merged thread's own): a list it added to gives back only those items. */
  from?: Fields;
  /** Fields that stay as they are, whatever they read. */
  stays?: readonly string[];
}

/**
 * `t` with the step `key` of `steps` off it, and the later steps that hold something else since (by key), for
 * withKeptSteps. The state goes back only with the summary, on a thread nothing was said on since the step but
 * what later steps brought, and while none of that waits for an answer. A list that changed since gives back
 * only the items the step added. Pure.
 */
export function takeStepOff(t: OrgThread, steps: readonly KeptStep[], key: string, o: StepOff = {}): { thread: OrgThread; steps: Map<string, Kept> } {
  const i = steps.findIndex((s) => s.key === key);
  const changed = new Map<string, Kept>();
  if (i < 0) return { thread: t, steps: changed };
  const step = steps[i]!, later = steps.slice(i + 1), all = [...new Set(steps.slice(i).flatMap((s) => Object.keys(s.fields)))];
  const view = withReplyFields(t, all), read = readSteps(view, steps, i);
  const next = { ...view };
  const keys = Object.keys(step.fields).filter((k) => !o.stays?.includes(k));
  const summary = keys.filter((k) => SUMMARY_FIELDS.has(k));
  const asLeft = (k: string): boolean => keptSig(view[k]) === step.fields[k]!.left;
  // The ids of the messages the summary is go with its words: one named since (thread-last-id.ts, which-message-name.ts) is no change of them.
  const ids = (k: string): boolean => k === 'last' || k === 'whichMessage', stands = (k: string): boolean => (ids(k) ? summary.every((x) => ids(x) || asLeft(x)) : asLeft(k));
  const summaryBack = summary.every(stands) && !(t.replyAt && t.replyAt > step.at);
  const broughtLater = (m: ThreadMessage): boolean => later.some((s) => s.brought(m));
  const since = t.messages.some((m) => (m.at > step.at && !broughtLater(m)) || (m.answer?.at ?? '') > step.at);
  const waits = t.messages.some((m) => broughtLater(m) && waitsForAnswer(t, m));
  const backs = (k: string): boolean => stands(k) && (k === 'state' ? summaryBack && !since && !waits : !SUMMARY_FIELDS.has(k) || summaryBack);
  const fieldsOf = (s: KeptStep): Kept => changed.get(s.key) ?? changed.set(s.key, { ...s.fields }).get(s.key)!;
  for (const k of keys) {
    const f = step.fields[k]!, mine = read[i]!.get(k)!;
    const over = later.findIndex((s) => s.fields[k]);
    if (over >= 0) {
      const theirs = read[i + 1 + over]!.get(k)!;
      if (theirs.wasSig === f.left && !(f.edit && mine.lost)) fieldsOf(later[over]!)[k] = keptField(mine.was, theirs.lost ? undefined : theirs.after, later[over]!.fields[k]!.left, mine.wasSig);
    } else if (stands(k) && !backs(k) && (k !== 'state' || !since)) {
      const holds = (s: KeptStep, of: (x: string) => boolean): boolean => Object.keys(s.fields).some(of);
      const heir = (WRITER.includes(k) ? later.find((s) => holds(s, (x) => WRITER.includes(x))) : undefined) ?? later.find((s) => k === 'state' || holds(s, (x) => SUMMARY_FIELDS.has(x)));
      if (heir) fieldsOf(heir)[k] = f;
    }
    if (backs(k)) { if (mine.was === undefined) delete next[k]; else next[k] = mine.was; continue; }
    // A list the step added items to, and something else was added to since (a task linked, a turn's mark).
    const [now, theirs, was] = [next[k], o.from?.[k], mine.was];
    if (SUMMARY_FIELDS.has(k) || !Array.isArray(now) || !Array.isArray(theirs) || (was !== undefined && !Array.isArray(was))) continue;
    const [had, added] = [new Set((was as unknown[] | undefined ?? []).map(keptSig)), new Set(theirs.map(keptSig))];
    const left = now.filter((x) => had.has(keptSig(x)) || !added.has(keptSig(x)));
    if (left.length) next[k] = left; else delete next[k];
  }
  return { thread: fromReplyFields(next, all), steps: changed };
}
