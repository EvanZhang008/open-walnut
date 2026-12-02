/**
 * A leader sending one standby batch to a real daemon, in a process of its own, for the test to
 * SIGKILL part way (remote-twin-e2e): `bun send-and-die.ts <json>` with
 * {port, home, target, spoolDir, stagingDir, walnut, slowMs}. Each chunk waits `slowMs` before it
 * goes, so the kill lands with some chunks there and some not. It prints `sending <pid>` once the
 * batch starts, and the batch's outcome if it ever ends.
 */
import { RemoteStandbyTarget, type DaemonLink } from '../../../../src/core/standby/remote-transport.js'
import { takeBatch } from '../../../../src/core/standby/index.js'
import { dialDaemonPort } from '../twin-socket-link.js'

const o = JSON.parse(process.argv[2] ?? '{}') as { port: number; home: string; target: string; spoolDir: string; stagingDir: string; walnut: string[]; slowMs: number }
const link = await dialDaemonPort(o.port)
const slow: DaemonLink = {
  hasCapability: (name) => link.hasCapability?.(name) ?? false,
  async send(cmd, params, timeoutMs) {
    if (cmd === 'fs.writePart') await new Promise((r) => setTimeout(r, o.slowMs))
    return link.send(cmd, params, timeoutMs)
  },
}
const t = new RemoteStandbyTarget({ connect: async () => slow, dir: o.target, walnut: o.walnut, spoolDir: o.spoolDir, linkWaitMs: 30_000, applyJobBytes: 0, applyPollMs: 200 })
console.log(`sending ${process.pid}`)
const out = await takeBatch({ home: o.home, transport: t, stagingDir: o.stagingDir })
console.log(`outcome ${JSON.stringify({ ok: out.ok, rawParts: t.stats.rawParts, base64Parts: t.stats.base64Parts })}`)
link.close()
process.exit(0)
