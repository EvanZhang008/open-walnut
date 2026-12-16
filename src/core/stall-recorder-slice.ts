/**
 * A slice of the stall recorder's rolling CPU profile around one short hold (stall-recorder.ts).
 *
 * A hold of a second or more keeps its whole profile window (300 KB of everything the server ran
 * in a minute). A hold of 250 ms to a second is far more common (2026-12-15, the Mac: 20 in two
 * hours, 13 of them in one hour) and kept nothing, so nothing named its code. For those the
 * recorder keeps only the samples inside the hold, 50 ms either side, and the nodes on their
 * stacks: 4 to 60 KB each on that day's profiles, median 13 KB.
 *
 * A slice holds function names, where each function is (a file's url, line and column) and
 * sample times, and nothing else of the window: every node is rebuilt from those fields alone, a
 * name is cut at SLICE_NAME_MAX, and a url keeps no query or fragment (a `data:` or `blob:` url
 * is its content, so only its scheme stays).
 *
 * Pure: the recorder decides which holds are cut and writes the files.
 */
import type { CpuProfile } from './stall-recorder-profiler.js';

/** Samples this long before and after the hold are kept with it (microseconds of profile time). */
export const SLICE_PAD_US = 50_000;
/** A function name is kept up to this many characters (the longest on 2026-12-15 had 1,463). */
export const SLICE_NAME_MAX = 120;
/** A url is kept up to this many characters (the longest on 2026-12-15 had 219). */
export const SLICE_URL_MAX = 300;
/**
 * A window with more nodes than this is not indexed, so no hold in it is cut. The index is built
 * in one turn of the loop: 0.25 ms for a real window (the largest on 2026-12-15 had 1,810 nodes),
 * 1.5 to 3.4 ms for one six to eight times that size, 5 to 13 ms for one ten times that size
 * (measured at load 129).
 */
export const SLICE_WINDOW_MAX_NODES = 12_000;
/** The record's heaviest stacks, and the callers kept under each one's top frame. */
const STACKS = 3;
const STACK_DEPTH = 8;

const NOT_CODE = new Set(['(root)', '(program)', '(idle)', '(garbage collector)']);

interface RawFrame { functionName?: unknown; scriptId?: unknown; url?: unknown; lineNumber?: unknown; columnNumber?: unknown }
interface RawNode { id: number; callFrame?: RawFrame; children?: number[] }

export interface SliceNode {
  id: number;
  callFrame: { functionName: string; scriptId: string; url: string; lineNumber: number; columnNumber: number };
  hitCount: number;
  children: number[];
}

/**
 * A window's samples in time order, and whether the node a sample is in is code: enough to say
 * how much of a hold the profile saw (sampledIn), for a window of any size. No map of the nodes:
 * one pass over the samples, and one over the nodes that reads only the few a sample is in.
 */
export interface SampleIndex {
  /** The time of each sample (profile microseconds). */
  times: Float64Array;
  samples: number[];
  /** Whether the node of this id, one a sample is in, is no code (the root, the program, idle, the collector). */
  notCode(id: number): boolean;
}

/** A window's profile, read once for every hold cut from it. */
export interface ProfileIndex extends SampleIndex {
  nodes: RawNode[];
  byId: Map<number, RawNode>;
  parent: Map<number, number>;
}

export interface ProfileSlice {
  /** A CPU profile of its own (DevTools and stall-profile-summary.mjs read it as any other). */
  profile: CpuProfile & { nodes: SliceNode[]; samples: number[]; timeDeltas: number[] };
  /** Samples kept: the hold's and the pad's either side. */
  samples: number;
  /** Samples inside the hold itself, and those of them with code on top. */
  held: number;
  heldCode: number;
  /** How much of the hold the samples with code on top stand for (ms), each for at most two
   *  sampling intervals (as profileHoldShare counts): a process that was stopped, or a machine
   *  asleep, leaves a hold with none. */
  sampledMs: number;
  /** The heaviest stacks inside the hold: the frame on top, then its callers, as `name url:line`. */
  stacks: Array<{ share: number; frames: string[] }>;
}

/** A function name as a slice keeps it: printable, and no longer than SLICE_NAME_MAX. */
export function sliceName(name: unknown): string {
  if (typeof name !== 'string' || name === '') return '';
  const printable = name.replace(/[\u0000-\u001f\u007f]/g, ' ');
  return printable.length > SLICE_NAME_MAX ? `${printable.slice(0, SLICE_NAME_MAX - 3)}...` : printable;
}

/**
 * Where a function is, as a slice keeps it: the url up to its query or fragment, without a
 * user or password, no longer than SLICE_URL_MAX. A `data:` or `blob:` url is only its scheme.
 */
export function sliceUrl(url: unknown): string {
  if (typeof url !== 'string' || url === '') return '';
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url)?.[1]?.toLowerCase();
  if (scheme === 'data' || scheme === 'blob') return `${scheme}:`;
  let end = url.length;
  for (const mark of ['?', '#']) {
    const at = url.indexOf(mark);
    if (at >= 0 && at < end) end = at;
  }
  return url.slice(0, end).replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@]*@/, '$1').slice(0, SLICE_URL_MAX);
}

const int = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : fallback);

function sliceFrame(cf: RawFrame | undefined): SliceNode['callFrame'] {
  return {
    functionName: sliceName(cf?.functionName),
    scriptId: typeof cf?.scriptId === 'string' || typeof cf?.scriptId === 'number' ? String(cf.scriptId).slice(0, 32) : '0',
    url: sliceUrl(cf?.url),
    lineNumber: int(cf?.lineNumber, -1),
    columnNumber: int(cf?.columnNumber, -1),
  };
}

/** `name url:line`, as the flight record's other frames are written (profileHoldShare). */
function frameText(cf: SliceNode['callFrame']): string {
  return `${cf.functionName || '(anonymous)'} ${cf.url ? `${cf.url.replace(/^file:\/\//, '')}:${cf.lineNumber + 1}` : '(native)'}`;
}

/** The time of each sample; null when the profile has none. */
function sampleTimes(profile: CpuProfile): Float64Array | null {
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  if (samples.length === 0 || deltas.length !== samples.length) return null;
  const times = new Float64Array(samples.length);
  let t = profile.startTime;
  for (let i = 0; i < samples.length; i++) { t += deltas[i]; times[i] = t; }
  return times;
}

const isNotCode = (n: RawNode): boolean => typeof n.callFrame?.functionName === 'string' && NOT_CODE.has(n.callFrame.functionName);

/** Null when the profile has no samples. */
export function indexSamples(profile: CpuProfile): SampleIndex | null {
  const times = sampleTimes(profile);
  if (!times) return null;
  const samples = profile.samples!;
  // Only a node a sample is in is read for its name: a window has thousands of nodes and a few dozen of those.
  const sampled = new Set<number>(samples);
  const notCode = new Set<number>();
  for (const n of profile.nodes as RawNode[]) if (sampled.has(n.id) && isNotCode(n)) notCode.add(n.id);
  return { times, samples, notCode: (id) => notCode.has(id) };
}

/**
 * Null when the profile has no samples to cut from. `base`: its samples' index when already read
 * (null: it has none).
 */
export function indexProfile(profile: CpuProfile, base?: SampleIndex | null): ProfileIndex | null {
  if (base === null) return null;
  const times = base ? base.times : sampleTimes(profile);
  if (!times) return null;
  const samples = base ? base.samples : profile.samples!;
  const nodes = profile.nodes as RawNode[];
  const byId = new Map<number, RawNode>();
  const parent = new Map<number, number>();
  for (const n of nodes) {
    byId.set(n.id, n);
    for (const c of n.children ?? []) parent.set(c, n.id);
  }
  // With the map a node is asked when a cut first meets it: the index reads no name.
  const known = new Map<number, boolean>();
  const notCode = base ? base.notCode : (id: number): boolean => {
    let no = known.get(id);
    if (no === undefined) {
      const n = byId.get(id);
      no = n !== undefined && isNotCode(n);
      known.set(id, no);
    }
    return no;
  };
  return { times, samples, notCode, nodes, byId, parent };
}

/** The first sample at or after `t` (the samples are in time order). */
function firstAtOrAfter(times: Float64Array, t: number): number {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * What the profile saw of the hold `[fromUs, toUs]` (profile microseconds): its samples, those
 * with code on top, and how much of the hold those stand for (ms), each for at most two sampling
 * intervals (as profileHoldShare counts). A process that was stopped, or a machine asleep, leaves
 * a hold with none.
 */
export function sampledIn(ix: SampleIndex, fromUs: number, toUs: number, intervalUs: number): { held: number; heldCode: number; sampledMs: number } {
  let held = 0, heldCode = 0, sampledUs = 0;
  const cap = 2 * intervalUs;
  for (let i = firstAtOrAfter(ix.times, fromUs); i < ix.times.length; i++) {
    const t = ix.times[i];
    if (t > toUs) break;
    held += 1;
    if (ix.notCode(ix.samples[i])) continue;
    heldCode += 1;
    const next = i + 1 < ix.times.length ? ix.times[i + 1] : t;
    sampledUs += Math.max(0, Math.min(next, t + cap, toUs) - t);
  }
  return { held, heldCode, sampledMs: Math.round(sampledUs / 1000) };
}

/**
 * The slice of the hold `[fromUs, toUs]` (profile microseconds): the samples inside it and
 * `padUs` either side, and the nodes on their stacks. Null when no sample falls there.
 */
export function cutSlice(ix: ProfileIndex, fromUs: number, toUs: number, intervalUs: number, padUs: number = SLICE_PAD_US): ProfileSlice | null {
  const first = firstAtOrAfter(ix.times, fromUs - padUs);
  const end = firstAtOrAfter(ix.times, toUs + padUs + 1);
  if (end <= first) return null;

  // The nodes on the kept samples' stacks, and how often each was on top.
  const hits = new Map<number, number>();
  const keep = new Set<number>();
  for (let i = first; i < end; i++) {
    const leaf = ix.samples[i];
    hits.set(leaf, (hits.get(leaf) ?? 0) + 1);
    for (let cur: number | undefined = leaf; cur !== undefined && !keep.has(cur); cur = ix.parent.get(cur)) keep.add(cur);
  }
  const nodes: SliceNode[] = [];
  const frames = new Map<number, SliceNode['callFrame']>();
  for (const n of ix.nodes) {
    if (!keep.has(n.id)) continue;
    const callFrame = sliceFrame(n.callFrame);
    frames.set(n.id, callFrame);
    nodes.push({ id: n.id, callFrame, hitCount: hits.get(n.id) ?? 0, children: (n.children ?? []).filter((c) => keep.has(c)) });
  }

  // The slice's own clock: from where the pad begins to where it ends, in whole microseconds.
  const startTime = Math.floor(fromUs - padUs);
  const samples: number[] = [];
  const timeDeltas: number[] = [];
  let prev = 0;
  for (let i = first; i < end; i++) {
    const at = Math.round(ix.times[i] - startTime);
    samples.push(ix.samples[i]);
    timeDeltas.push(at - prev);
    prev = at;
  }

  // Inside the hold itself: how much of it the profile saw, and its heaviest stacks.
  const { held, heldCode, sampledMs } = sampledIn(ix, fromUs, toUs, intervalUs);
  const byTop = new Map<string, { count: number; leaves: Map<number, number> }>();
  for (let i = first; i < end; i++) {
    const t = ix.times[i];
    if (t < fromUs || t > toUs) continue;
    const cf = frames.get(ix.samples[i]);
    if (!cf || ix.notCode(ix.samples[i])) continue;
    const top = frameText(cf);
    const group = byTop.get(top) ?? { count: 0, leaves: new Map<number, number>() };
    group.count += 1;
    group.leaves.set(ix.samples[i], (group.leaves.get(ix.samples[i]) ?? 0) + 1);
    byTop.set(top, group);
  }
  const stacks = [...byTop.values()].sort((a, b) => b.count - a.count).slice(0, STACKS).map((group) => {
    // Of the ways the top frame was reached, the one sampled most.
    const leaf = [...group.leaves.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const out: string[] = [];
    for (let cur: number | undefined = leaf; cur !== undefined && out.length < STACK_DEPTH; cur = ix.parent.get(cur)) {
      const cf = frames.get(cur);
      if (cf && !NOT_CODE.has(cf.functionName)) out.push(frameText(cf));
    }
    return { share: Math.round((group.count / held) * 100) / 100, frames: out };
  });

  return {
    profile: { nodes, startTime, endTime: Math.max(startTime + prev, Math.ceil(toUs + padUs)), samples, timeDeltas },
    samples: samples.length,
    held,
    heldCode,
    sampledMs,
    stacks,
  };
}
