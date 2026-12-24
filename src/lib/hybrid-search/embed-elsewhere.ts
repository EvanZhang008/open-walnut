/**
 * Embedding on another machine that runs the same model (EmbedderConfig.elsewhere, injected by the
 * host: this library knows no network). The embedder asks it for a query while its own query worker
 * is not warm (cold, loading, suspended for memory pressure), and for passages before its own passage
 * worker, so a machine short of memory keeps ranking by meaning and keeps giving new text vectors.
 *
 * The vector comes from there; everything read with it is read here. The recall and the rescore of
 * such a vector go through vector-reads.ts (no model, no embed worker, never the caller's thread).
 */
import type { QueryEmbedding, RecallHit } from './embedder.js';
import type { VectorReads } from './vector-reads.js';

/** What makes two vectors comparable: equal spaces give the same vector for the same text. */
export interface EmbedSpace {
  model: string;
  dims: number;
  dtype: string;
  pooling: string;
  queryPrefix: string;
  passagePrefix: string;
}

export function embedSpaceOf(c: {
  modelId: string; dims: number; dtype?: string; pooling?: string; queryPrefix?: string; passagePrefix?: string;
}): EmbedSpace {
  return {
    model: c.modelId, dims: c.dims, dtype: c.dtype ?? 'q8', pooling: c.pooling ?? 'mean',
    queryPrefix: c.queryPrefix ?? '', passagePrefix: c.passagePrefix ?? '',
  };
}

/** The doc a passage is of: who may read it is decided by it. */
export interface PassageSource {
  kind: string;
  ref: string;
  /** Told who embedded how many of its passages, and how long that took. */
  embedded?: (by: string, passages: number, ms: number) => void;
  /** This machine's own model must not run for it now (the person is at work on it). */
  notHere?: boolean;
}

/**
 * `busy`: one that may take them has no room now, ask again in a moment. `kept`: none that answers
 * now may read this doc. null: none answers now.
 */
export type PassagesElsewhere = { rows: Int8Array[]; by: string } | 'busy' | 'kept' | null;

/** Nothing here throws, and texts go without the model's prefixes: the other side adds its own. */
export interface EmbedElsewhere {
  /** A query asked now can be answered, and likely within `withinMs`. Read on every search: no I/O. */
  queryReady(withinMs: number): boolean;
  /** Null: refused or failed. It may answer after the caller stopped waiting. */
  query(text: string, space: EmbedSpace): Promise<{ vec: Int8Array; by: string } | null>;
  /** Passages asked now can be taken by someone (not every doc's: see `kept`). No I/O. */
  passagesReady(): boolean;
  /** Vectors of the first of `texts`, at least one, maybe fewer than asked. */
  passages(texts: string[], doc: PassageSource, space: EmbedSpace): Promise<PassagesElsewhere>;
}

/** How long the recall of a vector made elsewhere may take: it is read once and cached, so a cold
 *  read (the whole matrix off a cold disk) finishes for the next search when this one gave up. */
const RECALL_READ_MS = 15_000;

export interface QueryElsewhereDeps {
  elsewhere: () => EmbedElsewhere | null;
  space: EmbedSpace;
  reads: VectorReads | undefined;
  /** A vector of this prefixed text the cache holds, whatever its recall. */
  cachedVec: (prefixed: string) => Int8Array | undefined;
  remember: (key: string, entry: { vec: Int8Array; recall: RecallHit[]; at: number }) => void;
  counted: (by: string, ms: number) => void;
}

/** The query side: one ask per text in flight, its answer kept in the embedder's own query cache. */
export function createQueryElsewhere(deps: QueryElsewhereDeps) {
  const asking = new Map<string, Promise<{ vec: Int8Array; by: string } | null>>();
  const answering = new Map<string, Promise<QueryEmbedding | null>>();
  /** Vectors made elsewhere: their reads need no embed worker. */
  const made = new WeakSet<Int8Array>();

  const vecOf = (text: string, prefixed: string): Promise<{ vec: Int8Array; by: string } | null> => {
    let ask = asking.get(prefixed);
    if (!ask) {
      const from = deps.elsewhere();
      if (!from) return Promise.resolve(null);
      const since = Date.now();
      ask = from.query(text, deps.space).then((r) => {
        if (r) { made.add(r.vec); deps.counted(r.by, Date.now() - since); }
        return r;
      }, () => null).finally(() => { asking.delete(prefixed); });
      asking.set(prefixed, ask);
    }
    return ask;
  };

  return {
    ready: (withinMs: number): boolean => deps.elsewhere()?.queryReady(withinMs) === true,
    madeElsewhere: (vec: Int8Array): boolean => made.has(vec),
    /** The query's vector and recall; null when nobody elsewhere gave the vector. */
    ask(key: string, text: string, prefixed: string, recallK: number | undefined): Promise<QueryEmbedding | null> {
      let answer = answering.get(key);
      if (!answer) {
        answer = (async (): Promise<QueryEmbedding | null> => {
          const known = deps.cachedVec(prefixed);
          // The matrix is read while the vector is on its way, so a cold read costs the caller's wait
          // only what outlasts the way there and back (any vector reads it).
          if (!known && recallK && deps.reads) void deps.reads.recall(new Int8Array(deps.space.dims).fill(1), 1, RECALL_READ_MS);
          const got = known ? { vec: known, by: undefined } : await vecOf(text, prefixed);
          if (!got) return null;
          // The vector first: a caller whose wait ends during the recall's read still rescores with it.
          if (!known) deps.remember(key, { vec: got.vec, recall: [], at: 0 });
          const recall = recallK && deps.reads ? await deps.reads.recall(got.vec, recallK, RECALL_READ_MS) : [];
          // A recall that could not be read is not kept as "no neighbours": the vector is, and the
          // next search reads the recall again.
          deps.remember(key, { vec: got.vec, recall: recall ?? [], at: recall ? Date.now() : 0 });
          return { vec: got.vec, recall: recall ?? [], source: known ? 'cache' : 'elsewhere', ...(got.by ? { by: got.by } : {}), ...(recall ? {} : { recallMissing: true }) };
        })().catch(() => null).finally(() => { answering.delete(key); });
        answering.set(key, answer);
      }
      return answer;
    },
  };
}
