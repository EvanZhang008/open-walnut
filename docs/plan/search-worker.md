# A search worker: the keyword search off the event loop

Status: proposed (2026-12-12). Not built yet.

## Why

A search runs its keyword lanes as synchronous SQLite on the server's event loop, and every route
waits while it runs. On a search index of a heavy user's size (22,000 docs, about 157 MB of FTS
pages), the loop budget guard (`tests/core/loop-sqlite-budget.test.ts`) measured one search's calls:

| call (`src/lib/hybrid-search/query.ts`) | what it does | worst call |
|---|---|---|
| `runLane` | a bm25 lane: MATCH over common words, ranked | 196 to 218 ms CPU |
| `probeSet` | a coverage probe: MATCH per query word over the candidates | 48 ms |
| `searchKeyword` | the df gate: a bounded MATCH count per word | 34 ms |
| `vocabCounts` | exact doc counts of the query words and their forms | 4.7 MB read |

A whole search holds the loop 50 to 420 ms (bench on a 300 MB index, load 70). The budget is 25 ms
a call. No statement shape fixes this: the lanes are the search.

## What moves, what stays

- **Moves:** `keywordSearch` and everything it reads (word forms, spelling of the query, lanes,
  coverage, the df gate). It is a pure read of the index: it gets the query and its options and
  answers the keyword hits (doc ids, scores, the lane flags the blend needs).
- **Stays on the loop:** every write (`upsert`, `remove`, `rebuildAll`, the replica copy), on the
  one writing connection; the small reads after the pool (the cards of about 20 hits, `getDoc`).
- **Stays where it is:** the vector lane. The query embedding, the recall and the rescore already
  run in the embedding child process (`embed-worker.ts`), which holds its own read-only connection.
  The keyword pool from the worker feeds it as the pool from the loop does today.

## Where it runs

One long-lived worker thread per index file (the shared index and the thread index), opened on
first search, holding one read-only connection. Not the embedding child: that one is suspended
under memory pressure, and its start is tied to the model. The worker loads its code from the
runtime tree (`dist/lib/hybrid-search/...`), as the plugin database worker loads
`dist/lib/sqlite.js`, so it runs the same in the compiled file. The stored-text spelling reads
(`stored-typos.ts`, one worker per call today) move to it too.

## Ordering and read-your-write

Writes stay synchronous on the loop. Each query opens its own read transaction in the worker, and
the loop posts the query after any write it made has committed, so a search sees every write that
committed before it was asked (he searches for what he just typed). A query never keeps a snapshot
past its answer. Test: upsert a doc, search at once, find it.

## Busy, cancelled, late, dead

- **One query at a time per worker.** A newer query from the same caller replaces a waiting one;
  a running one is cancelled through a shared flag the worker checks between statements, and its
  answer is dropped (he typed past it).
- **Deadline:** 1.5 s a query (the slowest measured search is about 0.5 s). Late: the answer is
  degraded, not empty: one bounded title lane on the loop (`{title tsub}` MATCH, LIMIT 60), labelled
  so the caller can tell.
- **Dead or failing to start:** restarted once; after that the server searches on the loop as it
  does today (correct, slower), logs one warning, and tries the worker again after a cooldown.

## Hosts, the companion, older clients

No API changes. The worker is internal to each server, so the companion (a replica with the same
code) and every host use it alike; older clients and hosts see the same answers.

## Checks

- The guard drives searches on the real-size index: the four `query.ts` entries leave BASELINE.
- A test per point above: read-your-write, cancellation, deadline with the degraded answer, a
  dead worker and the fallback, the thread index.
- `walnut __selftest` in the compiled file runs one keyword search through the worker.

## Numbers expected

Loop time per search from 50 to 420 ms down to under 5 ms (posting the query, the hit cards, the
blend). Added latency about 1 to 2 ms a query (one message each way). The worker's CPU is what the
loop spends today.
