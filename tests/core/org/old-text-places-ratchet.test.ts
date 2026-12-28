/**
 * A node's words are messages, each stored with its own id and status. Before that they stood in two places: the answer kept on
 * a message of the user's, and the card's summary. Both are still there for the code that reads them, which goes block by block
 * (2026-12-27); till it is gone, no new code may join it: a reader of the old places does not know which message it read, so
 * words were drawn twice, or stayed unread after he read them.
 *
 * One module still reads them, for everyone who only wants the words: src/core/org/thread-said.ts (2026-12-28).
 *
 * tests/core/org/old-text-places.json holds how often each file reads and writes them, counted by type
 * (tests/helpers/old-text-places-scan.ts). It only shrinks: a file that does it more often is red with what to use instead, and one that
 * does it no more leaves the list (`bun tests/helpers/old-text-places-scan.ts --write`).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { grown, oldTextPlaces, PINS, type Pins, type PlacesScan } from '../../helpers/old-text-places-scan.js'

const repoRoot = path.resolve(__dirname, '../../..')
const pins = JSON.parse(fs.readFileSync(path.join(repoRoot, PINS), 'utf8')) as Pins

/** In a worker thread where the runtime runs a .ts module as one (bun), else here: building both programs is one long call. */
async function scan(): Promise<PlacesScan> {
  if (!(globalThis as { Bun?: unknown }).Bun) return oldTextPlaces(repoRoot)
  const worker = new Worker(path.join(repoRoot, 'tests/helpers/old-text-places-scan.ts'), { workerData: { oldTextPlaces: true, repoRoot } })
  try {
    return await new Promise<PlacesScan>((resolve, reject) => {
      worker.once('message', (is: PlacesScan) => resolve(is))
      worker.once('error', reject)
      worker.once('exit', (code) => reject(new Error(`the scan's worker exited with ${code} before it answered`)))
    })
  } finally { void worker.terminate() }
}

describe('the two old places of a node\'s words', () => {
  it('are read and written by no more code than is pinned', async () => {
    const is = await scan()
    expect(is.files).toBeGreaterThan(1000)
    expect(grown(is, pins)).toEqual([])
    expect(Object.keys(pins).filter((f) => !is.places[f]), `these are through with the old places: bun tests/helpers/old-text-places-scan.ts --write`).toEqual([])
  }, 600_000)

  it('a new reader is named with its line and what to read instead', () => {
    const is: PlacesScan = { files: 1, places: { 'src/a.ts': { answer_read: 2 } }, lines: { 'src/a.ts answer_read': [3, 9] } }
    expect(grown(is, { 'src/a.ts': { answer_read: 2 } })).toEqual([])
    expect(grown(is, {})).toEqual([expect.stringMatching(/^src\/a\.ts \(line 3, 9\): answer_read 2, pinned 0\. Ask src\/core\/org\/thread-said\.ts for the words/)])
  })
})
