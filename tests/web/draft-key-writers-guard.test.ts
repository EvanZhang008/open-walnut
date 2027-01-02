/**
 * Every write of words into a draft key goes through ONE door, writeDraft (web/src/utils/drafts.ts),
 * so the store knows the draft has a new revision: its words show in every box even when they
 * equal words a send took.
 *
 * 2026-12-03: after an accepted send, the same words written into the key again by anything but
 * typing (a composer's prefill wrote localStorage itself) were hidden as a copy of the send, and the
 * prefilled box emptied itself. Every write other than a box's own typed words and a send's own
 * write is now a revision (writeDraft; a raw localStorage write is one too, through the write mirror,
 * drafts.ts onWrite). What skips the mirror (rawLocalStorage) skips the door as well.
 *
 * Read off the source by what each call does (tests/web/helpers/draft-source.ts): every raw write of
 * a draft key, and every write that skips the mirror, is listed with why it is not a box's words;
 * a new one fails until it becomes writeDraft or says why. Behaviour: refused-words-stored.
 */
import { describe, it, expect } from 'vitest'
import { draftWrites, tally, unmirroredWrites, webSources } from './helpers/draft-source'

/**
 * Why a raw write is no word draft:
 *  - store: the draft store's own records (refused sends' ownership, the write stamps).
 *  - record: a list or record of its own under a draft-prefixed key (an ask page list, a draft
 *    column's settings, a file editor's stash, a seed's base, the pictures kept beside a box's words), never a box's words.
 */
const RAW_WRITES: Record<string, Record<string, { calls: number; why: 'store' | 'record' }>> = {
  'utils/drafts.ts': { FAILED_KEY: { calls: 2, why: 'store' } },
  'utils/draft-mirror.ts': { META_KEY: { calls: 1, why: 'store' } },
  'utils/thread-stack-persist.ts': { key: { calls: 1, why: 'record' } },
  'utils/file-drafts.ts': { 'STASH_PREFIX + fileDraftKey(host, target)': { calls: 1, why: 'record' } },
  'components/sessions/draft-column-persist.ts': { 'draftColumnKey(d.id)': { calls: 1, why: 'record' } },
  'components/board/BoardReplyDock.tsx': { baseKey: { calls: 1, why: 'record' } },
  'components/org/pick-undo.tsx': { key: { calls: 1, why: 'record' } },
}

/** Writes past the mirror: the store and the mirror only. `key`: a server copy adopted on a pull, which the store takes as a revision (draft-mirror.ts `adopted`). */
const UNMIRRORED: Record<string, Record<string, number>> = {
  'utils/drafts.ts': { FAILED_KEY: 2 },
  'utils/draft-mirror.ts': { META_KEY: 1, key: 1 },
}

const calls = (list: typeof RAW_WRITES) =>
  Object.fromEntries(Object.entries(list).map(([f, keys]) => [f, Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v.calls]))]))

describe('every write of a draft key goes through writeDraft', () => {
  const files = webSources()

  it('every raw write of a draft key is listed, with why it is not a box\'s words', () => {
    expect(tally(draftWrites(files)), 'write words into a draft key with writeDraft (utils/drafts.ts), or list the write in RAW_WRITES with why').toEqual(calls(RAW_WRITES))
  })

  it('only the store and its mirror write past the write mirror', () => {
    expect(tally(unmirroredWrites(files)), 'rawLocalStorage.set skips the mirror and the draft write door: use localStorage or writeDraft').toEqual(UNMIRRORED)
  })

  it('the finder sees the writes it must', () => {
    const found = draftWrites([{ rel: 'x.tsx', src: [
      'localStorage.setItem(draftKeyRef.current, composed);',
      'const key = sessionDraftKey(id); localStorage.setItem(key, text);',
      'window.localStorage.setItem(`draft:board:${id}`, text);',
      'store.setItem(draftColumnKey(id), v);',
      'localStorage.setItem(LS_TAB_KEY, v);',
      'writeDraft(draftKey, text);',
    ].join('\n') }])
    expect(found.map((c) => c.key)).toEqual(['draftKeyRef.current', 'key', '`draft:board:${id}`', 'draftColumnKey(id)'])
  })
})
