/**
 * A stream file's epoch (`dev:ino:birthtimeMs`, src/providers/stream-epoch-core.ts)
 * names one incarnation of the file. macOS gives a volume a new st.dev at every
 * mount, so after a reboot the same file reads another dev. Comparing whole epoch
 * strings took each reboot as "every stream file was recreated" (2026-12-17: dev
 * 16777234 -> 16777232, 31 sessions logged "consumedOffset epoch reset accepted",
 * mid-turn ones lost their watermark to 0, fold checkpoints were thrown away).
 *
 * The class has two members, and a guard for each:
 *  - the formula is written once (streamEpochOf); a second copy fails here;
 *  - epochs are compared with sameStreamEpoch; a raw `===` / `!==` on a value
 *    named streamEpoch, `.epoch`, recordEpoch, fileEpoch or rewrittenFrom fails
 *    here unless its file is listed below as comparing an unrelated counter, or
 *    the line says why it wants the whole string (`raw-epoch-ok`).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { sameStreamEpoch, streamEpochIdentity, streamEpochOf } from '../../src/providers/stream-epoch-core.js'

const ROOT = path.resolve(__dirname, '../..')

/** Files whose `.epoch` is not a stream file's epoch: a counter, a lease, a fence. */
const UNRELATED_EPOCHS: Record<string, string> = {
  'src/core/cron/store.ts': 'trigger state epoch',
  'src/core/cron/trigger-apply.ts': 'trigger state epoch',
  'src/core/cron/trigger-audit.ts': 'trigger state epoch',
  'src/core/host-server/manager.ts': 'host server start epoch',
  'src/core/leader/backup-gateway.ts': 'leader epoch',
  'src/core/leader/backup-leader.ts': 'leader epoch',
  'src/core/leader/permit/client.ts': 'permit epoch',
  'src/core/leader/permit/rules.ts': 'permit epoch',
  'src/core/leader/permit/store.ts': 'permit epoch',
  'src/core/org/node-view.ts': 'leader switch epoch',
  'src/core/org/thread-popup.ts': 'popup render epoch',
  'src/core/plugins/backend-handover-gate.ts': 'daemon connection epoch',
  'src/core/session-channel/permit-pair.ts': 'permit epoch',
  'src/core/session-servers.ts': 'server list epoch',
  'src/core/sessions/session-cron-metadata.ts': 'daemon epoch',
  'src/core/vault/agent-save.ts': 'vault agent epoch',
  'src/core/vault/agent-trash.ts': 'vault agent epoch',
  'src/core/vault/bitwarden-switch-ask.ts': 'vault agent epoch',
  'src/lib/link-stream.ts': 'link stream epoch',
  'src/providers/daemon-trigger-commands.ts': 'trigger state epoch',
  'src/providers/daemon-trigger-runs.ts': 'trigger state epoch',
  'src/providers/leader-core.ts': 'leader epoch',
  'src/providers/start-given-core.ts': 'leader epoch',
  'src/providers/oneshot-client.ts': 'connection epoch',
  'src/providers/port-scan-core.ts': 'port scan epoch',
  'src/providers/trigger-state-seed-core.ts': 'trigger state epoch',
  'src/web/routes/browser-view-stream.ts': 'browser view stream epoch',
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name)
    if (e.isDirectory()) sourceFiles(rel, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(rel)
  }
  return out
}

const CMP = /([\w$.?[\]()!]+)\s*(===|!==)\s*([\w$.?[\]()!]+)/g
const bare = (x: string): string => x.replace(/^[(!]+|\)+$/g, '')
const isEpoch = (x: string): boolean => /(streamEpoch|\.epoch|recordEpoch|fileEpoch|rewrittenFrom)$/.test(bare(x))
const isLiteral = (x: string): boolean => /^(undefined|null|true|false|\d+)$/.test(bare(x))

/** Raw equality comparisons on a stream-epoch-named value, as `file:line: text`. */
function rawEpochCompares(): string[] {
  const hits: string[] = []
  for (const file of sourceFiles('src')) {
    if (file === 'src/providers/stream-epoch-core.ts' || UNRELATED_EPOCHS[file]) continue
    const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n')
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line) || lines[i - 1]?.includes('raw-epoch-ok') || line.includes('raw-epoch-ok')) return
      for (const m of line.matchAll(CMP)) {
        const [, a, , b] = m
        if (isLiteral(a) || isLiteral(b)) continue
        if (/typeof\s*$/.test(line.slice(0, m.index))) continue
        if (isEpoch(a) || isEpoch(b)) hits.push(`${file}:${i + 1}: ${m[0]}`)
      }
    })
  }
  return hits
}

describe('stream epoch identity', () => {
  const st = { dev: 16777234, ino: 2582261370, birthtimeMs: 1797163603826.75 }

  it('the formula is dev:ino:floor(birthtimeMs)', () => {
    expect(streamEpochOf(st)).toBe('16777234:2582261370:1797163603826')
    expect(streamEpochIdentity(streamEpochOf(st))).toBe('2582261370:1797163603826')
  })

  it('the same file after a reboot (a new st.dev) is the same epoch', () => {
    expect(sameStreamEpoch(streamEpochOf(st), streamEpochOf({ ...st, dev: 16777232 }))).toBe(true)
  })

  it('another inode or another birth time is another file', () => {
    expect(sameStreamEpoch(streamEpochOf(st), streamEpochOf({ ...st, ino: st.ino + 1 }))).toBe(false)
    expect(sameStreamEpoch(streamEpochOf(st), streamEpochOf({ ...st, birthtimeMs: st.birthtimeMs + 1 }))).toBe(false)
  })

  it('missing epochs compare as === does', () => {
    expect(sameStreamEpoch(undefined, undefined)).toBe(true)
    expect(sameStreamEpoch(null, null)).toBe(true)
    expect(sameStreamEpoch('1:2:3', undefined)).toBe(false)
    expect(sameStreamEpoch(undefined, '1:2:3')).toBe(false)
    expect(sameStreamEpoch('e1', 'e1')).toBe(true)
    expect(sameStreamEpoch('e1', 'e2')).toBe(false)
    // Another shape is compared whole: two parts never match a three-part epoch.
    expect(sameStreamEpoch('2:3', '1:2:3')).toBe(false)
    // No birth time: the inode alone is not enough, so the whole string decides.
    expect(sameStreamEpoch('1:438:0', '2:438:0')).toBe(false)
    expect(sameStreamEpoch('1:438:0', '1:438:0')).toBe(true)
  })
})

describe('stream epoch ratchet', () => {
  it('the dev:ino:birthtime formula is written only in stream-epoch-core.ts', () => {
    const copies: string[] = []
    for (const file of sourceFiles('src')) {
      if (file === 'src/providers/stream-epoch-core.ts') continue
      fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').forEach((line, i) => {
        // Concatenated (`dev + ':' + ino`) or a template (`${st.dev}:${st.ino}`).
        if (/\bdev\b[^\n]{0,40}\bino\b[^\n]{0,40}birthtime/.test(line) && /[`'"]:|\}:\$\{/.test(line)) copies.push(`${file}:${i + 1}`)
      })
    }
    expect(copies, 'build the epoch with streamEpochOf (src/providers/stream-epoch-core.ts)').toEqual([])
  })

  it('stream epochs are compared with sameStreamEpoch, never === / !==', () => {
    expect(rawEpochCompares(), 'compare with sameStreamEpoch (src/providers/stream-epoch-core.ts), or list an unrelated counter in UNRELATED_EPOCHS').toEqual([])
  })

  it('every file listed as unrelated still exists', () => {
    for (const file of Object.keys(UNRELATED_EPOCHS)) expect(fs.existsSync(path.join(ROOT, file)), file).toBe(true)
  })
})
