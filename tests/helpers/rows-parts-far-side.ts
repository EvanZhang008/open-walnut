/**
 * The other ends of a host's rows send, each in a process of its own, so their work is never on the
 * loop a test measures (tests/core/session-channel/rows-parts-loop.test.ts). Run with bun:
 *
 *   leader <parts: 0|1> [records]
 *       A ws server standing for a leader's door. It answers the host's hello with a resume
 *       (after -1: the rows first; rows-parts-v1 named when parts is 1), parses every frame, and
 *       says `done <rows>` once the rows are in (a rows-end, or the one rows frame), and
 *       `recs <n>` once the facts frames after them held `records` records. Says `port <n>` first.
 *   host <rows.json> <door url> <records: none|before|during>
 *       A host: a HostChannel whose own rows are the file's dials the door as host-dialer.ts does
 *       (a ws client, every byte masked). Its fact log holds each row whole once (the emitter's
 *       start, a `resync` row record): `before` the link, or `during` the rows send (after the send's
 *       position, so the leader applies them after the end). Says `linked` once the socket is open.
 *   lock <sessions.sqlite>
 *       Takes the store's write lock at `lock` on stdin and says `locked`; lets it go at `go`.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

const [mode, ...args] = process.argv.slice(2)
const say = (line: string): void => { process.stdout.write(`${line}\n`) }

async function leader(parts: boolean, records: number): Promise<void> {
  const { WebSocketServer } = await import('#ws')
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 64 * 1024 * 1024 })
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
  wss.on('connection', (ws) => {
    let rows = 0
    let recs = 0
    ws.on('message', (raw) => {
      const f = JSON.parse(String(raw)) as { op?: string; logId?: string; walnutId?: string; hostId?: string; rows?: unknown[] }
      if (f.op === 'hello') {
        ws.send(JSON.stringify({ ch: 'sf', op: 'resume', walnutId: f.walnutId, hostId: f.hostId, permitNumber: 0, epoch: 1, logId: f.logId, after: -1, reads: parts ? ['stand-down-held-v1', 'rows-parts-v1'] : ['stand-down-held-v1'] }))
      } else if (f.op === 'rows-part') rows += f.rows?.length ?? 0
      else if (f.op === 'rows-end') say(`done ${rows}`)
      else if (f.op === 'rows') say(`done ${f.rows?.length ?? 0}`)
      else if (f.op === 'facts' && records > 0 && recs < records) {
        recs += (f as { recs?: unknown[] }).recs?.length ?? 0
        if (recs >= records) say(`recs ${recs}`)
      }
    })
  })
  say(`port ${(wss.address() as { port: number }).port}`)
}

async function host(rowsFile: string, url: string, records: string): Promise<void> {
  const rows = JSON.parse(fs.readFileSync(rowsFile, 'utf8')) as Array<{ claudeSessionId: string }>
  const { FactLog } = await import('../../src/core/session-channel/fact-log.js')
  const { HostChannel, isChannelFrame } = await import('../../src/core/session-channel/channel.js')
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rows-parts-host-'))
  const log = await FactLog.open({ dir, walnutId: args[3] ?? 'w1', flushMs: 1, durable: false })
  const writeRecords = async () => { for (const r of rows) log.append(r.claudeSessionId, 'row', { resync: true, patch: r }); await log.flush() }
  if (records === 'before') await writeRecords()
  const channel = new HostChannel({
    log, walnutId: args[3] ?? 'w1', hostId: args[4] ?? 'devbox-a',
    ownRows: async () => { if (records === 'during') await writeRecords(); return rows as never },
  })
  const { WebSocket } = await import('#ws')
  const ws = new WebSocket(url, { maxPayload: 64 * 1024 * 1024 })
  ws.on('open', () => {
    const link = {
      send: (f: unknown) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(f)) },
      sendText: (text: string) => { if (ws.readyState === ws.OPEN) ws.send(text) },
      buffered: () => ws.bufferedAmount,
      close: () => ws.close(),
      role: 'leader' as const,
    }
    const h = channel.attach(link as never)
    ws.on('message', (raw) => { const f = JSON.parse(String(raw)) as unknown; if (isChannelFrame(f)) h.onFrame(f) })
    ws.on('close', () => { h.onClose(); void fsp.rm(dir, { recursive: true, force: true }).finally(() => process.exit(0)) })
    say('linked')
  })
}

async function lock(dbPath: string): Promise<void> {
  const { Database } = await import('bun:sqlite' as string) as { Database: new (p: string) => { exec(sql: string): void; close(): void } }
  const db = new Database(dbPath)
  db.exec('PRAGMA busy_timeout = 5000')
  const lines = readline.createInterface({ input: process.stdin })
  lines.on('line', (line) => {
    if (line === 'lock') { db.exec('BEGIN IMMEDIATE'); db.exec("UPDATE sessions SET title = title WHERE claude_session_id = 'none'"); say('locked') }
    if (line === 'go') { db.exec('COMMIT'); say('free') }
    if (line === 'exit') { db.close(); process.exit(0) }
  })
  say('ready')
}

if (mode === 'leader') void leader(args[0] === '1', Number(args[1]) || 0)
else if (mode === 'host') void host(args[0]!, args[1]!, args[2] ?? 'none')
else if (mode === 'lock') void lock(args[0]!)
else { process.stderr.write(`unknown mode ${mode}\n`); process.exit(2) }
