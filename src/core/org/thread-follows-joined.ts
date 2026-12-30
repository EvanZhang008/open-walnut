/**
 * How many Requests the open cards hold, and how many they would hold if each question the agent said goes on from another
 * (`followsTo`) were in that one's Request (step `follows_joined` of thread-one-shape-run.ts, which only counts). Until 2026-12-30 each
 * question was a Request of its own, and one that built on an answer was only linked to it. What an agent wrote is all this goes by,
 * never his words.
 *
 * Each link is tried as the step `one_request` makes it (thread-one-request.ts), one after the other, and `pairs` are those it takes:
 * the list to give that step. A pair that would end a question of his nobody answered, because the other's answer would stand for it,
 * is left apart and named (`would_end`); so is one the step refuses, by why. Pure.
 */
import { drawnRequests } from './request-groups.js';
import { joinRequests } from './thread-one-request.js';
import type { Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import type { RequestThread } from './thread-requests.js';
import type { OrgThread } from './threads-model.js';

interface Pair { keep: string; join: string }
export interface FollowsOn { requests: number; left: number; pairs: Pair[]; would_end: Array<Pair & { waits: string[] }>; refused: Array<Pair & { why: string }> }
const count = (t: OrgThread | undefined): number => (t ? drawnRequests(t as unknown as RequestThread).filter((r) => r.n > 0).length : 0);

/** The open thread `kept`; null for a closed one. */
export function followsOn(kept: Raw, read: ReadBy, now: number): FollowsOn | null {
  const t = read(kept);
  if (!t || t.closed) return null;
  const out: FollowsOn = { requests: count(t), left: 0, pairs: [], would_end: [], refused: [] };
  let made = kept;
  for (const m of t.messages as Array<{ id: string; followsTo?: string; sameAs?: string }>) {
    if (!m.followsTo || m.sameAs) continue;
    const pair = { keep: m.followsTo, join: m.id }, one = joinRequests(made, [pair], read, now), no = one.refused[0];
    if (no) out.refused.push({ ...pair, why: no.why });
    else if (one.waits_no_more.length) out.would_end.push({ ...pair, waits: one.waits_no_more });
    else { out.pairs.push(pair); made = one.made; }
  }
  out.left = count(read(made) ?? undefined);
  return out;
}

export interface FollowsCount { cards: number; requests: number; left: number; joined: number; would_end: number; refused: Record<string, number> }
export function followsCounts(all: readonly FollowsOn[]): FollowsCount {
  const sum = (of: (f: FollowsOn) => number): number => all.reduce((n, f) => n + of(f), 0), refused: Record<string, number> = {};
  for (const f of all) for (const r of f.refused) refused[r.why] = (refused[r.why] ?? 0) + 1;
  return { cards: all.filter((f) => f.requests > 0).length, requests: sum((f) => f.requests), left: sum((f) => f.left), joined: sum((f) => f.pairs.length), would_end: sum((f) => f.would_end.length), refused };
}
