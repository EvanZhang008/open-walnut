/**
 * The net-sim upload drill: a Walnut server update's upload to the follower host over the link,
 * the way a host network machine gets one (daemon-service-update.ts withServiceExecutable through
 * daemon-net-update-io.ts), run inside the leader server's own process so its bytes take the real
 * link, its pace and its sockets. leader-boot.ts runs it when /sim/run/upload-drill.req.json
 * appears; `netsim.sh upload` writes that file.
 *
 * The request: `gz` (the new walnut file's gz on the leader), `base` (the file the host's service
 * runs, on the follower), `version` (the new file's `__daemon --version`), and optionally
 * `cutAfterBytes` (the link drops once that much of the upload went: what the host keeps is what a
 * Mac restart leaves), `loop` (upload again and again until `/sim/run/upload-drill.stop` appears,
 * each one from nothing: the host's upload dirs are removed first), `fresh` (remove them before the
 * first upload too). Each upload is one line of /sim/run/upload-drill.out.jsonl: its time, the
 * bytes of its file parts as they were handed to the link (base64 text or bytes), the leader's
 * interface bytes up meanwhile, and how it ended.
 *
 * Refuses to run anywhere but a net-sim leader.
 */
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(import.meta.dirname, '../../..')
const src = (f: string) => path.join(REPO, f)
const RUN = '/sim/run'
const OUT = `${RUN}/upload-drill.out.jsonl`
const STOP = `${RUN}/upload-drill.stop`

interface Request { gz: string; base: string; version: string; cutAfterBytes?: number; loop?: boolean; fresh?: boolean; host?: string }

const txBytes = (): number => {
  try { return Number(fs.readFileSync('/sys/class/net/eth0/statistics/tx_bytes', 'utf8').trim()) } catch { return -1 }
}
const partBytes = (data: unknown): number => (typeof data === 'string' ? data.length : data instanceof Uint8Array ? data.length : 0)

export async function runUploadDrill(req: Request): Promise<void> {
  if (process.env.NETSIM_MACHINE !== 'leader' || !process.env.HOME?.startsWith('/sim/')) throw new Error('not a net-sim leader')
  const dc = await import(src('src/providers/daemon-connection.ts')) as { peekDaemonConnection(host: string): { send(cmd: string, p?: Record<string, unknown>, t?: number): Promise<Record<string, unknown>> } | null }
  const ioMod = await import(src('src/providers/daemon-net-update-io.ts')) as { createNetUpdateIo(conn: unknown, o?: Record<string, unknown>): { run(c: string, t?: number): Promise<string> } }
  const up = await import(src('src/providers/daemon-service-update.ts')) as { withServiceExecutable(s: unknown, v: string, io: unknown, fn: (e: string) => Promise<unknown>): Promise<unknown> }
  const gz = fs.readFileSync(req.gz)
  const host = req.host ?? 'simdev'
  for (let i = 0; ; i++) {
    const conn = dc.peekDaemonConnection(host)
    if (!conn) throw new Error(`no link to ${host}`)
    let sent = 0, parts = 0
    let cut = false
    // The link as the update sees it: every file part counted as it was handed over; past the cut, the link is gone.
    const link = {
      send: async (cmd: string, params: Record<string, unknown> = {}, timeoutMs?: number) => {
        if (fs.existsSync(STOP)) throw new Error(`DaemonConnection not connected to ${host} (the drill was stopped)`)
        if (cmd === 'fs.writePart') {
          if (req.cutAfterBytes !== undefined && sent >= req.cutAfterBytes) { cut = true; throw new Error(`DaemonConnection not connected to ${host} (the drill cut the link)`) }
          sent += partBytes(params.data)
          parts++
        }
        return conn.send(cmd, params, timeoutMs)
      },
    }
    const io = ioMod.createNetUpdateIo(link)
    if (req.fresh || i > 0) await io.run('rm -rf /tmp/open-walnut-update.*', 30_000)
    const t0 = performance.now()
    const tx0 = txBytes()
    let outcome = 'ok', error = ''
    try {
      await up.withServiceExecutable({ binary: null, gz, base: req.base }, req.version, io, async () => undefined)
    } catch (e) {
      outcome = cut ? 'cut' : fs.existsSync(STOP) ? 'stopped' : 'failed'
      error = (e instanceof Error ? e.message : String(e)).slice(0, 300)
    }
    fs.appendFileSync(OUT, JSON.stringify({
      i, at: new Date().toISOString(), ms: Math.round(performance.now() - t0), outcome, error,
      partBytes: sent, parts, txBytes: tx0 >= 0 ? txBytes() - tx0 : null, gzBytes: gz.length,
    }) + '\n')
    if (!req.loop || fs.existsSync(STOP)) return
  }
}
