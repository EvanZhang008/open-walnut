/**
 * Every module that does work on `pagehide` is listed here with how its writes outlive the page
 * (2026-11-01: the visit batch sent at a reload was cancelled, because its POST was an ordinary
 * request). A new pagehide handler fails this test until it is classified, and a raw write fetch
 * in any of them must carry keepalive.
 *   client  : writes through web/src/api/client.ts, which sends a write made while the page hides
 *             or leaves with keepalive, at once (tests/web/api-client-page-exit.test.ts)
 *   raw     : its own fetch with keepalive, or navigator.sendBeacon
 *   local   : changes memory or browser storage, or posts to a parent frame, nothing over the network
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../web/src')
const KNOWN: Record<string, 'client' | 'raw' | 'local'> = {
  'api/client.ts': 'client',
  'api/read-lifecycle.ts': 'local', // only marks suspended reads and notifies in-memory listeners
  'api/page-visits.ts': 'client',
  'components/settings/inputs/useCommitField.ts': 'client',
  'components/settings/inputs/useSettingsAutoSave.ts': 'client',
  'components/settings/sections/AdvancedSection.tsx': 'client',
  'components/settings/sections/SttSection.tsx': 'client',
  // The held deletes leave as batch POSTs through the client (a page-exit DELETE is cancelled by WebKit).
  'undo/TaskUndoContext.tsx': 'client',
  'utils/draft-mirror.ts': 'raw',
  'utils/ui-prefs-sync.ts': 'raw',
  'utils/time-tracking.ts': 'raw',
  'utils/browser-logger.ts': 'raw',
  // Moves the block report it held one tick (timer-alignment.ts) into browser-logger's buffer and
  // calls its beaconFlush: the network write is browser-logger.ts's sendBeacon.
  'utils/main-thread-tracer.ts': 'local',
  // Hands its last speed budgets window to the sender main.tsx gives it: browser-logger.ts's sendBeacon.
  'utils/client-budgets.ts': 'local',
  // Ends a chat open still waiting as left, in memory, before client-budgets.ts's last report (beforeLastReport).
  'utils/session-open-latency.ts': 'local',
  // A voice input's music hold: its release at pagehide goes by navigator.sendBeacon.
  'api/media-hold.ts': 'raw',
  // A preview page's state for the disk: keepalive when it fits the browser's keepalive body limit (about
  // 64 KB); a larger one written at unload is lost only for its last WRITE_MS of changes.
  'components/common/preview-page-storage.ts': 'raw',
  'components/chat/island-store.ts': 'local',
  'components/chat/island-runtime.ts': 'local',
  'hooks/usePhoneRestore.ts': 'local',
  'popout/useAskSnapshots.ts': 'local', // the side panel Ask's snapshot goes to the parent frame, its history to IndexedDB
  'popout/useHomeSnapshots.ts': 'local', // the first page's snapshot goes to the parent frame by postMessage
  'components/common/FileContentView.tsx': 'local', // the unsaved text goes to localStorage and the IndexedDB draft store
  'components/common/use-media-place.ts': 'local', // where a video or audio file stands goes to localStorage in the same call (file-view-state.ts saveMediaPlace)
  'components/sessions/useReadingPlace.ts': 'local', // the reading place it still owed goes to localStorage (reading-place.ts flushPlaces)
  // Where each Threads list was read, still owed to this tab's sessionStorage: nothing goes to the server.
  'components/org/thread-place-store.ts': 'local',
  'components/org/OneCardFoot.tsx': 'local', // words he discarded leave localStorage (discardDraft); the mirror's own pagehide, which runs after this one, sends the removal
  'components/org/card-opens.ts': 'local', // the reply and the unseen answers he had open in a card go to the tab's sessionStorage in one write
  // The folds' last action goes into localStorage; its server copy rides ui-prefs-sync's keepalive
  // flush, which carries it because the same write runs at visibilitychange to hidden, before pagehide.
  'components/tasks/useFoldStore.ts': 'local',
  // Unsaved drawing edits go to the draft store (localStorage); its server mirror is draft-mirror.ts's.
  'components/drawing/DrawingWorkspace.tsx': 'local',
  // Only removes this tab's heartbeat from localStorage, so a later tab may adopt its drafts at once.
  'components/drawing/drawing-store.ts': 'local',
  // His presses still waiting for their frame (Acknowledge, Undo, his words on a card): thread PATCHes through the client.
  'utils/write-after-paint.ts': 'client',
  // An Acknowledge of a decision still in its ten seconds: a letter's and a Board choice's leave through the client; one on a
  // thread is kept until the server took it (kept-writes.ts), so a send cut off by the page's end is made by the next page.
  'components/org/ack-grace.ts': 'client',
  // The words typed in a note and not saved: a copy goes to localStorage first, then the note's save goes through the client.
  'components/notes/unsaved-copies.ts': 'client',
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return walk(p)
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []
  })
}

/** Each `fetch(` call's text up to its closing parenthesis. */
function fetchCalls(src: string): string[] {
  const out: string[] = []
  const re = /\bfetch\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    let depth = 0
    let i = m.index + 'fetch'.length
    for (; i < src.length; i++) {
      if (src[i] === '(') depth++
      else if (src[i] === ')' && --depth === 0) break
    }
    out.push(src.slice(m.index, i + 1))
  }
  return out
}

const files = walk(ROOT)
  .filter((f) => /['"]pagehide['"]/.test(fs.readFileSync(f, 'utf8')))
  .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))

describe('page-exit writes outlive the page', () => {
  it('every module with a pagehide handler is classified', () => {
    expect(files.filter((f) => !(f in KNOWN))).toEqual([])
    expect(Object.keys(KNOWN).filter((f) => !files.includes(f))).toEqual([])
  })

  it.each(files)('%s: a raw write fetch carries keepalive', (file) => {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
    const bad = fetchCalls(src).filter((c) => /method:\s*['"`](POST|PUT|PATCH|DELETE)/.test(c) && !/keepalive/.test(c))
    expect(bad).toEqual([])
    if (KNOWN[file] === 'raw') expect(/keepalive:\s*(?!false\b)\S|sendBeacon\(/.test(src)).toBe(true)
  })
})
