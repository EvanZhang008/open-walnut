/**
 * A companion asks every sender for small TCP packets (scripts/cloud/small-packets.sh).
 *
 * 2026-12-25: a home router damaged some of the big packets the user's Mac sent, TLS ended the
 * connection each time, and the Mac's link to the companion broke 12 times in ten minutes while a
 * phone was reading through it. The damage itself needs that router; what is held here is that a new
 * box is set up with the setting, that it stays at a size measured clean, and that the real script
 * takes it back when it did not work (every command that touches the network is a stub on PATH).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { guardedPath } from '../setup/exec-guard.js'

const CLOUD = path.join(import.meta.dirname, '../../scripts/cloud')
const SCRIPT = path.join(CLOUD, 'small-packets.sh')
const DHCP = 'default via 10.0.0.1 dev ens5 proto dhcp src 10.0.0.9 metric 100'
const CONF = 'etc/70-ens5.network.d/60-walnut-small-packets.conf'

/** `ip` lists the DHCP route, and before it ours once the file asks for it and a reload took it in. */
const STUBS: Record<string, string> = {
  systemctl: 'exit "${STUB_NETWORKD:-0}"',
  networkctl: `case "$1" in
  status) echo "   Network File: \${STUB_FILE:-/usr/lib/systemd/network/70-ens5.network}" ;;
  reload) echo reload >> "$STUB/log"; rm -f "$STUB/route"
    f="$STUB/${CONF}"; [ -f "$f" ] && sed -n 's/^Metric=//p; s/^TCPAdv.*=//p' "$f" | tr '\\n' ' ' > "$STUB/route" ;;
esac
exit 0`,
  ip: `ours() { [ -f "$STUB/route" ] && read -r m s < "$STUB/route"; [ -n "$m" ] && echo "default via 10.0.0.1 dev ens5 proto static metric $m advmss $s"; }
[ "\${STUB_NO_ROUTE:-0}" = 1 ] && exit 0
if [ "\${STUB_LOSES:-0}" = 1 ]; then echo "${DHCP}"; ours; else ours; echo "${DHCP}"; fi
exit 0`,
  'systemd-run': 'for a in "$@"; do last="$a"; done; printf %s "$last" > "$STUB/undo"; echo undo-armed >> "$STUB/log"',
  curl: 'exit "${STUB_CURL:-0}"',
  sleep: 'exit 0',
}

const made: string[] = []
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

function box() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-small-packets-'))
  made.push(root)
  for (const d of ['bin', 'etc', 'run']) fs.mkdirSync(path.join(root, d))
  for (const [name, body] of Object.entries(STUBS)) fs.writeFileSync(path.join(root, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  const env = { PATH: guardedPath([path.join(root, 'bin')], '/usr/bin:/bin:/usr/sbin:/sbin'), STUB: root, WALNUT_NET_ETC: `${root}/etc`, WALNUT_NET_RUN: `${root}/run`, WALNUT_NET_TRIES: '2' }
  const sh = (args: string[], over: Record<string, string> = {}) => {
    const r = spawnSync('/bin/bash', args, { env: { ...env, ...over }, encoding: 'utf8' })
    return { code: r.status, out: r.stdout + r.stderr }
  }
  return {
    run: (over?: Record<string, string>) => sh([SCRIPT], over),
    /** The undo as the timer would run it. */
    undo: () => sh(['-c', fs.readFileSync(path.join(root, 'undo'), 'utf8')]),
    conf: () => (fs.existsSync(path.join(root, CONF)) ? fs.readFileSync(path.join(root, CONF), 'utf8') : null),
    log: () => (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8').trim().split('\n') : []),
    etc: () => fs.readdirSync(path.join(root, 'etc')),
  }
}

describe('small packets to a companion', () => {
  it('setup.sh runs it before the server starts', () => {
    const setup = fs.readFileSync(path.join(CLOUD, 'setup.sh'), 'utf8')
    const at = setup.indexOf('scripts/cloud/small-packets.sh"')
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(setup.indexOf('[10/10] Enable services'))
  })

  it('asks for segments no larger than the size measured clean (1220 was not), the undo armed first; a second run changes nothing', () => {
    const b = box()
    expect(b.run()).toMatchObject({ code: 0 })
    expect(Number(/^TCPAdvertisedMaximumSegmentSize=(\d+)$/m.exec(b.conf()!)![1])).toBeLessThanOrEqual(1000)
    expect(b.log()).toEqual(['undo-armed', 'reload'])
    expect(b.undo().code).toBe(0)
    expect(b.conf()).not.toBeNull()
    expect(b.run().out).toContain('already asked for')
    expect(b.log()).toEqual(['undo-armed', 'reload'])
  })

  it.each([
    ['the box cannot reach out with it', { STUB_CURL: '7' }, 'cannot reach out'],
    ['another default route is preferred to it', { STUB_LOSES: '1' }, 'did not take'],
  ])('says so and is undone when %s', (_why, over, says) => {
    const b = box()
    const r = b.run(over)
    expect(r.code).toBe(1)
    expect(r.out).toContain(says)
    b.undo()
    expect(b.conf()).toBeNull()
    expect(b.log().at(-1)).toBe('reload')
  })

  it.each([
    ['another network manager', { STUB_NETWORKD: '3' }, 'not run by systemd-networkd'],
    ['no default route', { STUB_NO_ROUTE: '1' }, 'no IPv4 default route'],
    ['a device no .network file runs', { STUB_FILE: 'n/a' }, 'not run by a .network file'],
  ])('touches nothing on a box with %s, and says why', (_what, over, says) => {
    const b = box()
    const r = b.run(over)
    expect(r.code).toBe(1)
    expect(r.out).toContain(says)
    expect(b.etc()).toEqual([])
    expect(b.log()).toEqual([])
  })
})
