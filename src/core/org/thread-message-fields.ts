/**
 * The fields stage 1 of his thread design adds to a thread's messages
 * (numbered by thread-message-numbers.ts): their shapes, the check that keeps each well-formed, and
 * what a door that sets them by id (routes/thread-items-v1.ts) is refused, read under the node's
 * lock on the file the write holds. Browser-safe and pure; additive fields only.
 */
import type { OrgThread } from './thread-types.js';
import type { ThreadWriter } from './thread-message-types.js';
import type { ThreadReply } from './thread-requests.js';
import { holdsLines } from './thread-one-wording.js';

/** A message by its internal id (tm- his, rp- the node's or its first post) and the thread that held it when it was named. */
export interface ItemRef { thread: string; id: string }
/** Where a message was before it moved, or before it gave way to an older one holding its number: that thread and its number there. */
/** `was`: where it was before that, hop by hop (a merge of a merge), so each split back gives it the number it had there. */
export interface ItemWas { thread: string; n: number; was?: ItemWas }
/** A message of the node put aside until a time (stored only: the status rule that reads it is stage 2). */
export interface ReplySnooze { until: string; at: string; by: ThreadWriter }
export const ARTIFACT_KINDS = ['link', 'file', 'cr'] as const;
export type ArtifactKind = typeof ARTIFACT_KINDS[number];
/** Something the thread produced or points at: a link, a file path, a code review. */
/** `by: 'user'`: he put it there himself, so an agent's list never takes it off. */
export interface ThreadArtifact { kind: ArtifactKind; ref: string; title?: string; by?: 'user' }
export const THREAD_ARTIFACTS_MAX = 20;
/** What a thread holds after merges: each thread's own links stay, a long way past what one may be given. */
export const THREAD_ARTIFACTS_KEPT = 100;
export const ARTIFACT_REF_MAX = 1000;
export const ARTIFACT_TITLE_MAX = 200;
/** A message's TL;DR: one line, at most this long. */
export const ITEM_TLDR_MAX = 400;

/** On every message: his, the node's reply, the node's first post. */
export interface ItemFields { n?: number; was?: ItemWas; by?: ThreadWriter; replyTo?: ItemRef }
/** On a message of the node (a reply, the first post): its id too, its TL;DR and its snooze. */
export interface ReplyItemFields extends ItemFields { id?: string; tldr?: string; snoozed?: ReplySnooze; /** The ids of the messages whose place this one took, for whoever still names one (withIdsOf). */ tookIds?: string[] }
/** On a thread. */
export interface ItemThreadFields { nextN?: number; artifacts?: ThreadArtifact[] }

/** What a door sets by id on one thread (null takes a field off). `replies` names the node's messages, its first post included. */
export interface ItemStamps {
  thread: string;
  by: ThreadWriter;
  artifacts?: ThreadArtifact[] | null;
  /** One link put on the thread or taken off (by its `ref`), beside what stands there when it is written. */
  artifact?: { add: ThreadArtifact } | { remove: string };
  replies?: ReadonlyArray<{ id: string; tldr?: string | null; replyTo?: ItemRef | null; snooze?: { until: string } | null; /** The message's words as his card drew them: other words now, and nothing is set (thread_changed). */ words?: string }>;
  messages?: ReadonlyArray<{ id: string; replyTo?: ItemRef | null }>;
}

/** An id of the node's message: opaque, `rp-` and twelve hex digits (an id stored by an earlier build in another rp- form still reads). */
export const REPLY_ID_RE = /^rp-[\w-]{3,80}$/;
const isReplyId = (v: unknown): v is string => typeof v === 'string' && REPLY_ID_RE.test(v);
// Shapes only: an id an older writer gave in another form still reads (never dropped, never given again).
const THREAD_RE = /^th-[\w-]{3,80}$/;
const MESSAGE_RE = /^tm-[\w-]{3,80}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isTime = (v: unknown): v is string => isStr(v) && Number.isFinite(Date.parse(v));
export const validN = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;
export const validItemRef = (v: unknown): v is ItemRef => isObj(v) && isStr(v.thread) && THREAD_RE.test(v.thread) && isStr(v.id) && (MESSAGE_RE.test(v.id) || REPLY_ID_RE.test(v.id));
const validWas = (v: unknown): v is ItemWas => isObj(v) && isStr(v.thread) && THREAD_RE.test(v.thread) && validN(v.n);
export const validWriter = (v: unknown): v is ThreadWriter => v === 'human' || v === 'agent' || (isStr(v) && /^task:\S{1,128}$/.test(v));
const validSnooze = (v: unknown): v is ReplySnooze => isObj(v) && isTime(v.until) && isTime(v.at) && validWriter(v.by);
/** One line, not blank, at most ITEM_TLDR_MAX. */
export const validTldr = (v: unknown): v is string => isStr(v) && !!v.trim() && v.length <= ITEM_TLDR_MAX && !/[\r\n]/.test(v);

/** A list of artifacts as kept: the well-formed ones, each cut to its caps, at most THREAD_ARTIFACTS_KEPT; null when `v` is no list. Pure. */
export function artifactsOf(v: unknown): ThreadArtifact[] | null {
  if (!Array.isArray(v)) return null;
  const out: ThreadArtifact[] = [];
  for (const a of v) {
    if (!isObj(a) || !(ARTIFACT_KINDS as readonly unknown[]).includes(a.kind) || !isStr(a.ref) || !a.ref.trim()) continue;
    const title = isStr(a.title) && a.title.trim() ? a.title.trim().slice(0, ARTIFACT_TITLE_MAX) : undefined;
    out.push({ kind: a.kind as ArtifactKind, ref: a.ref.trim().slice(0, ARTIFACT_REF_MAX), ...(title ? { title } : {}), ...(a.by === 'user' ? { by: 'user' as const } : {}) });
    if (out.length >= THREAD_ARTIFACTS_KEPT) break;
  }
  return out;
}

/** The thread's list after `s`: one link more or less, or a whole list. An agent's whole list takes the
 *  place of the agents' links alone: one the user put there leaves only when it is taken off by name. */
export function artifactsAfter(kept: readonly ThreadArtifact[] | undefined, s: Pick<ItemStamps, 'artifacts' | 'artifact' | 'by'>): ThreadArtifact[] {
  let list = [...(kept ?? [])];
  const is = (ref: string) => (a: ThreadArtifact) => a.ref.toLowerCase() === ref.toLowerCase();
  if (s.artifacts !== undefined) {
    const given = artifactsOf(s.artifacts) ?? [];
    const his = s.by === 'human' ? [] : list.filter((a) => a.by === 'user');
    list = [...his, ...given.filter((a) => !his.some(is(a.ref)))];
  }
  if (s.artifact && 'remove' in s.artifact) { const off = is(s.artifact.remove); list = list.filter((a) => !off(a)); }
  if (s.artifact && 'add' in s.artifact && !list.some(is(s.artifact.add.ref))) list.push(s.artifact.add);
  return list.slice(0, THREAD_ARTIFACTS_KEPT);
}

/** The links of two threads that became one: the kept one's, then the other's. Past the cap the user's own stay. */
export function artifactsJoined(kept: readonly ThreadArtifact[] | undefined, gone: readonly ThreadArtifact[] | undefined): ThreadArtifact[] {
  const all = new Map<string, ThreadArtifact>();
  for (const a of [...(kept ?? []), ...(gone ?? [])]) {
    const had = all.get(a.ref.toLowerCase());
    all.set(a.ref.toLowerCase(), had ? { ...a, ...had, ...(a.by === 'user' ? { by: 'user' as const } : {}) } : a);
  }
  const list = [...all.values()];
  return list.length <= THREAD_ARTIFACTS_KEPT ? list : [...list.filter((a) => a.by === 'user'), ...list.filter((a) => a.by !== 'user')].slice(0, THREAD_ARTIFACTS_KEPT);
}

/** A message's fields of this module as a record holds them. */
export type ItemRec = ReplyItemFields;
const CHECKS: Array<[keyof ItemRec, (v: unknown) => boolean, boolean]> = [
  ['n', validN, false], ['was', validWas, false], ['by', validWriter, false], ['replyTo', validItemRef, false],
  ['id', isReplyId, true], ['tookIds', (v) => Array.isArray(v) && v.every(isReplyId), true], ['tldr', validTldr, true], ['snoozed', validSnooze, true],
];

/** `x` without its malformed fields (his message holds no node-only field: its `id` is its own tm- id). Pure. */
export function cleanedItem<T extends ItemRec>(x: T, node: boolean): T {
  let out = x;
  for (const [k, ok, nodeOnly] of CHECKS) {
    if (nodeOnly && !node) continue;
    if (x[k] === undefined || ok(x[k])) continue;
    if (out === x) out = { ...x };
    delete (out as Record<string, unknown>)[k];
  }
  return out;
}

/**
 * `stays`, with the ids of the messages `gone` that it took the place of, and those they had taken: what was told of one
 * (a card in the chat, TurnWrite.replies) finds this one by it. Pure.
 */
export function withIdsOf<R extends object>(stays: R, gone: readonly object[]): R {
  type Of = { id?: unknown; tookIds?: unknown };
  const { id: own, tookIds: had } = stays as Of, took = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const ids = [...new Set([...took(had), ...gone.flatMap((r) => [(r as Of).id, ...took((r as Of).tookIds)])])].filter((id): id is string => isReplyId(id) && id !== own);
  return ids.length ? { ...stays, tookIds: ids } : stays;
}

/** The request view's copy of the first post among its replies (thread-requests.ts openerReply): the same message as the first post, never numbered again. */
export const isOpenerCopy = (r: { from?: string }): boolean => r.from === 'opener';
/** `post` with its copy among its replies named by the post's own id: one message, one id. The same object when it says so already, or the post has none. Pure. */
export function copyNamed<P extends { id?: string; replies?: readonly { from?: string; id?: string }[] }>(post: P): P {
  const { id, replies } = post;
  return id && replies?.some((r) => isOpenerCopy(r) && r.id !== id) ? { ...post, replies: replies.map((r) => (isOpenerCopy(r) ? { ...r, id } : r)) } : post;
}

type Snoozes = { snoozed?: ReplySnooze };
/** The snooze of `r`, a reply of the thread whose first post is `post`: the first post's copy has it on the post, where every door writes it. */
export const snoozeOf = (r: object & { from?: string }, post: object | undefined, copy = isOpenerCopy(r)): ReplySnooze | undefined => (r as Snoozes).snoozed ?? (copy ? (post as Snoozes | undefined)?.snoozed : undefined);
/**
 * `r` is put aside until later. The one question for every writer that marks replies as handled (2026-12-28: three of them looked
 * at the reply alone, so a summary took off his list for good the first post he had put aside until the next day).
 */
export const asideNow = (r: object & { from?: string }, post: object | undefined, now: number): boolean => Date.parse(snoozeOf(r, post)?.until ?? '') > now;

/** The node's messages of a thread by id (its first post, its replies but the first post's copy) and his. */
function idsOf(t: OrgThread): { node: Map<string, ItemRec>; his: Set<string> } {
  const node = new Map<string, ItemRec>();
  const o = t.opener as (ItemRec & { replies?: ThreadReply[] }) | undefined;
  if (o?.id) node.set(o.id, o);
  for (const r of o?.replies ?? []) if (r.id && !isOpenerCopy(r)) node.set(r.id, r);
  for (const m of t.messages) for (const r of m.replies ?? []) if (r.id) node.set(r.id, r);
  return { node, his: new Set(t.messages.map((m) => m.id)) };
}

/** The message `r` no longer says the words his card drew (`words`; none named: not asked): his act on it was on other words. One rule for his Snooze and his Acknowledge by name. A write can change a message in place and keep its name and time. A card that drew every line of it, with those of an older copy (thread-one-wording.ts), drew its words. Pure. */
export const reworded = (words: string | undefined, r: { text?: unknown } | undefined): boolean => {
  const flat = (x: unknown): string => (isStr(x) ? x.replace(/\s+/g, ' ').trim() : '');
  return words !== undefined && flat(r?.text) !== flat(words) && !holdsLines(words, String(r?.text ?? ''));
};

/** Why a door's fields by id cannot go on this thread now, or null: read under the lock, on the file the write holds. */
export interface ItemsRefusal { status: 400 | 404 | 409; code: 'no_thread' | 'no_message' | 'thread_changed' | 'bad_input'; message: string }

/**
 * The refusal of `s` on the file's thread `s.thread`, or null. A thread that moved to another node
 * (its pointer or the copy it left) or was merged into another: 409 naming where it is now; a
 * message the thread does not hold (gone since the caller read it): 404; one whose words are no longer the ones
 * he saw (`words`): 409, as his Acknowledge of it is; a reply-to naming a message
 * no thread of the node holds (a merge or move took it, or it never was): 400 naming it. Pure.
 */
export function itemsRefusal(threads: readonly OrgThread[], s: ItemStamps): ItemsRefusal | null {
  const t = threads.find((x) => x.id === s.thread);
  if (!t) return { status: 404, code: 'no_thread', message: `No thread ${s.thread} on this node.` };
  if (t.movedTo) return { status: 409, code: 'thread_changed', message: `Thread ${s.thread} moved to ${t.movedTo.title} (${t.movedTo.task}): set its fields there (node "${t.movedTo.task}").` };
  if (t.mergedInto) return { status: 409, code: 'thread_changed', message: `Thread ${s.thread} was merged into ${t.mergedInto.id}: read that thread and name its ids.` };
  if (!t.messages.length && !t.opener) return { status: 404, code: 'no_thread', message: `Thread ${s.thread} holds no messages here.` };
  const { node, his } = idsOf(t);
  const missing = [...(s.replies ?? []).filter((r) => !node.has(r.id)), ...(s.messages ?? []).filter((m) => !his.has(m.id))].map((x) => x.id);
  if (missing.length) return { status: 404, code: 'no_message', message: `Not in thread ${s.thread}: ${missing.join(', ')} (thread_get lists its message ids and each reply's id).` };
  const other = (s.replies ?? []).find((r) => reworded(r.words, node.get(r.id) as { text?: unknown }));
  if (other) return { status: 409, code: 'thread_changed', message: `The message ${other.id} in thread ${s.thread} changed after he saw it: nothing was set on it, it stays on his card for him to read.` };
  const refs = [...(s.replies ?? []), ...(s.messages ?? [])].map((x) => x.replyTo).filter((r): r is ItemRef => !!r);
  const nowhere = refs.filter((r) => !holds(threads, r));
  return nowhere.length ? { status: 400, code: 'bad_input', message: `reply_to names a message no thread of this node holds: ${nowhere.map((r) => `${r.id} in ${r.thread}`).join(', ')} (thread_get lists each thread's message ids and each reply's id).` } : null;
}

/** Whether a live thread of `threads` (not moved or merged away) holds the message `r` names. Pure. */
function holds(threads: readonly OrgThread[], r: ItemRef): boolean {
  const t = threads.find((x) => x.id === r.thread);
  if (!t || t.movedTo || t.mergedInto) return false;
  const { node, his } = idsOf(t);
  return node.has(r.id) || his.has(r.id);
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Whether the stored thread `t` holds what `s` set (the snooze by its time): a door answers 200 only then. Pure. */
export function stampsHeld(t: OrgThread | undefined, s: ItemStamps): boolean {
  if (!t) return false;
  if ((s.artifacts !== undefined || s.artifact) && !same(t.artifacts ?? [], artifactsAfter(t.artifacts, s))) return false;
  if (s.artifact && 'add' in s.artifact && !t.artifacts?.some((a) => a.ref.toLowerCase() === (s.artifact as { add: ThreadArtifact }).add.ref.toLowerCase())) return false;
  const { node } = idsOf(t);
  for (const r of s.replies ?? []) {
    const x = node.get(r.id);
    if (!x) return false;
    if (r.tldr !== undefined && !same(x.tldr, r.tldr)) return false;
    if (r.replyTo !== undefined && !same(x.replyTo, r.replyTo)) return false;
    if (r.snooze !== undefined && (r.snooze === null ? x.snoozed !== undefined : x.snoozed?.until !== new Date(r.snooze.until).toISOString())) return false;
  }
  for (const m of s.messages ?? []) {
    const x = t.messages.find((y) => y.id === m.id);
    if (!x || (m.replyTo !== undefined && !same(x.replyTo, m.replyTo))) return false;
  }
  return true;
}
