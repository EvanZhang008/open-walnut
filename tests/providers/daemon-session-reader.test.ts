/**
 * Whose companion link may read a session's history (daemon-session-owner.ts sessionReaderOf): the
 * Walnut of the session's latest spawn here. The journal's own Walnut names a respawn from the
 * journal's first home only once that home's spec is gone (no server of this daemon serves it): a
 * data dir served now is its server's Walnut's, whatever the journal said when the session began.
 * The real daemons run the layouts in host-server-own-session-owner-twins.test.ts; a data dir that a
 * spec serves for another Walnut later cannot be set up there (a dir is per Walnut, and the shared
 * legacy dir is fenced by its .walnut-id mark), so the order is pinned here on the module itself.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDaemonSessionOwner } from '../../src/providers/daemon-session-owner.js'

const SID = 'aaaaaaaa-7777-4777-8777-777777777777'
const DATA = '/fixture/host-root/walnuts/wmarina/data'
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

function owner(o: { servedBy?: string; journalWalnut?: string }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dso-reader-'))
  dirs.push(dir)
  const servedWalnutOf = (home: string) => (home === DATA ? o.servedBy : undefined)
  return createDaemonSessionOwner({
    daemonEnv: {} as never, HOME_DIR: dir, DAEMON_DIR: dir, SERVICE_MODE: false, DAEMON_STATE_DIR: '', IS_PROD_DAEMON_DIR: false,
    STREAMS_DIR: path.join(dir, 'streams'), SPAWN_JOURNAL: path.join(dir, 'spawn-journal.jsonl'), DAEMON_INSTANCE_ID: 'fixture',
    execFile: ((_f: string, _a: string[], _o: unknown, cb: (e: Error | null, out?: string) => void) => cb(new Error('no ps here'))) as never,
    killProcessGroup: () => {}, isProcessGroupAlive: () => false, sessions: new Map(),
    // The journal's first line of SID: started from the data dir, for the Walnut it named then.
    journaledIds: () => new Set([SID]), forgetJournaledSids: () => {}, journaledHome: () => DATA,
    journaledHomes: new Map([[SID, DATA]]), journaledWalnuts: new Map(o.journalWalnut ? [[SID, o.journalWalnut]] : []),
    walnutOfHome: (home: string) => servedWalnutOf(home) ?? home, servedWalnutOf,
    walnutScope: { canonical: (h: string) => h } as never,
    offlineHost: { ownerOf: () => undefined }, setTimeout, logMsg: () => {},
  } as never)
}

describe('the Walnut that may read a session\'s history', () => {
  it('the spec gone: the journal\'s Walnut for its first home', () => {
    expect(owner({ journalWalnut: '/fixture/marina-home' }).sessionReaderOf(SID)).toBe('/fixture/marina-home')
  })

  it('the data dir served now: its server\'s Walnut, not the one the journal named', () => {
    expect(owner({ servedBy: '/fixture/acme-home', journalWalnut: '/fixture/marina-home' }).sessionReaderOf(SID)).toBe('/fixture/acme-home')
  })
})
