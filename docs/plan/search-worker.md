# A search worker: the keyword search off the event loop

Status: built (2026-12-15), with the changes from this plan listed under "As built" at the end.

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

## As built (2026-12-15)

- **What runs there:** `keywordHits` whole (the lanes, df gate, word forms, identifier reads, cards
  and the coverage probes, which no longer go to the kept reader), the scope's ids, the recall docs'
  cards and the hits' texts (`getDocs`, for `searchLaneOn` and the person-words metas in
  `src/core/search.ts`). Files: `src/lib/hybrid-search/search-reader.ts` (the loop's side),
  `search-worker-core.ts` (the worker's), `search-worker.ts` (the entry: a tsup entry, and a
  compiled-in entry of the binary as `history-ready-worker.ts` is).
- **Workers per index handle:** one, started on the first search or by `warmSearchWorker()` (the
  server warms it a few seconds after the open); after 10 minutes without a request
  (`searchWorkerIdleMs`) it gives back its page cache and stays, since a start costs the next search
  about 100 ms; a second only while a request waits
  behind a busy one (he typed past a search still running), ended after a minute idle. Before, the
  loop ran one search while the kept reader read another's probes, so one worker alone made three
  requests 600 ms apart slower than before. The kept reader stays only for a follower copy's
  stamps; a leader's index never starts it.
- **Late, dead, failing to start:** never the loop, and no degraded title lane (a bm25 lane over a
  common word is one native call that cannot be bounded). A worker that dies under a request is
  replaced and the request sent once more; one past its deadline (5 s, the probes' deadline before,
  from the call) is ended; one that cannot start, or is not open by a read's deadline, refuses
  reads for 30 s. A read the worker answers with an error (a locked or bad page) is a failed read
  too. The search rejects with `SearchWorkerError` (reason and time, one warn line per reason every
  10 s with the count it stands for), and `src/core/search.ts` answers without the index as on any
  index failure; after a late or unavailable worker, the request's later index lanes take their
  fallback at once instead of waiting a deadline each.
- **Cancellation:** a request the browser drops (`res` closes first, web/routes/search.ts) aborts
  its signal: the lanes not yet asked are not asked, its reads still queued leave the queue, and a
  read a worker has begun stops at its next statement (a shared flag the worker checks before
  each one), its answer dropped. One statement is not cut: a bm25 lane runs to its end.

