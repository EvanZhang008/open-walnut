/**
 * The sign-ins a host's checks read through (trigger-sign-in-core.ts, routines/trigger-sign-ins.ts):
 * which checks read through one (their run line and the script files it calls, three levels), when it
 * counts as out (the probe exits 1; anything else is unknown and changes nothing), how often the
 * probe runs, and what the server sends with each def.
 *
 * 2026-12-21: after scripts could say "unreadable", a Slack watch whose script still printed a bare
 * fire:false while its sign-in was out said "no change" 257 times in five hours.
 */
import { describe, it, expect, afterEach } from 'vitest'
import {
  createSignInWatch, namesSignIn, scriptPathsOf, signInStateOf, signInsKey, signedOutReason, validateSignIns,
  SIGN_IN_FRESH_MS, SCRIPT_FILES_MAX, type SignInWatchIo,
} from '../../src/providers/trigger-sign-in-core.js'
import { triggersSetHash, validateTriggerDef, type TriggerDef } from '../../src/providers/trigger-check-core.js'
import { checkDefOf, compileTriggerDefs, type CheckJob } from '../../src/core/routines/trigger-push.js'
import { growth } from '../helpers/wall-clock-cures.js'
import { setTriggerSignIns, signInsForHost } from '../../src/core/routines/trigger-sign-ins.js'

const SIGN_IN = { name: 'The work sign-in', check: 'probe-work', uses: ['planted-tool', '.planted/cookie'] }

function fakeIo(files: Record<string, string>, exits: Record<string, number | 'throw' | 'timeout'>) {
  const clock = { now: 1_000_000 }
  const probes: string[] = []
  const reads: string[] = []
  const io: SignInWatchIo = {
    probe: async (check) => {
      probes.push(check)
      const e = exits[check]
      if (e === 'throw') throw new Error('spawn failed')
      if (e === 'timeout') return { exitCode: null, timedOut: true }
      return { exitCode: e ?? 0 }
    },
    stat: async (p) => (p in files ? { mtimeMs: files[p]!.length, size: files[p]!.length } : null),
    read: async (p) => { reads.push(p); return files[p] ?? null },
    nowMs: () => clock.now,
    home: '/home/u',
  }
  return { io, clock, probes, reads }
}

afterEach(() => { setTriggerSignIns([]) })

describe('which checks read through a sign-in', () => {
  it('finds the script files a run line names, and the ones they name', () => {
    expect(scriptPathsOf(`set -o pipefail; bash /home/u/t/check.sh | python3 -I -c 'x'`, { home: '/home/u', cwd: '/w' })).toEqual(['/home/u/t/check.sh'])
    expect(scriptPathsOf(`python3 ~/a/b.py && sh ./c.sh "$HOME/d.mjs" data.json /etc/x.conf`, { home: '/home/u', cwd: '/w' }))
      .toEqual(['/home/u/a/b.py', '/w/./c.sh', '/home/u/d.mjs'])
    expect(scriptPathsOf(`exec python3 /home/u/t/check.py`, { home: '/home/u', cwd: '/w' })).toEqual(['/home/u/t/check.py'])
  })

  it('a word matches in any case, as a whole word; a path anywhere; one word of the sign-in is enough', () => {
    expect(namesSignIn('call PLANTED-TOOL read', SIGN_IN)).toBe(true)
    expect(namesSignIn('curl -b ~/.planted/cookie', SIGN_IN)).toBe(true)
    expect(namesSignIn('df -h /', SIGN_IN)).toBe(false)
    const sso = { uses: ['sso'] }
    expect(namesSignIn('aws sso login', sso)).toBe(true)
    expect(namesSignIn('process the lesson', sso)).toBe(false)
    expect(namesSignIn('run planted-tool-v2', SIGN_IN)).toBe(false)
    expect(namesSignIn('x=/opt/planted-tool/bin', SIGN_IN)).toBe(true)
  })

  it('the shape of the Slack watch of 2026-12-21: a run line piping a shell script that execs a script naming the tool', async () => {
    const { io } = fakeIo({
      '/home/u/.w/triggers/chat-monitor/check.sh': 'set -uo pipefail\n\nexec python3 /home/u/.w/triggers/chat-monitor/check.py\n',
      '/home/u/.w/triggers/chat-monitor/check.py': 'def _search(q):\n    return call(["planted-tool", "search", q])\n',
    }, { 'probe-work': 1 })
    const run = `set -o pipefail; bash /home/u/.w/triggers/chat-monitor/check.sh | python3 -I -c 'import sys,json\nL=sys.stdin.read().splitlines()\nprint(L[-1])'`
    expect(await createSignInWatch(io).signedOut({ check: { run }, signIns: [SIGN_IN] })).toEqual(SIGN_IN)
  })

  it('a file with no extension is read as a script only with a #! line', async () => {
    const { io } = fakeIo({
      '/home/u/bin/watch-reviews': '#!/bin/sh\nplanted-tool list\n',
      '/home/u/bin/blob': 'ELF planted-tool',
    }, { 'probe-work': 1 })
    const watch = createSignInWatch(io)
    expect(await watch.signedOut({ check: { run: '/home/u/bin/watch-reviews' }, signIns: [SIGN_IN] })).toEqual(SIGN_IN)
    expect(await watch.signedOut({ check: { run: '/home/u/bin/blob --once' }, signIns: [SIGN_IN] })).toBeUndefined()
  })

  it('reads a check that names the tool up to three files down, and none that does not', async () => {
    const { io } = fakeIo({
      '/home/u/t/check.sh': 'exec python3 /home/u/t/check.py\n',
      '/home/u/t/check.py': 'subprocess.run(["planted-tool", "read"])\n',
    }, { 'probe-work': 1 })
    const watch = createSignInWatch(io)
    expect(await watch.signedOut({ check: { run: 'bash /home/u/t/check.sh' }, signIns: [SIGN_IN] })).toEqual(SIGN_IN)
    const deep = fakeIo({ '/s/wrap.py': 'run("/s/check.py")', '/s/check.py': 'run("/s/read.py")', '/s/read.py': 'planted-tool' }, { 'probe-work': 1 })
    expect(await createSignInWatch(deep.io).signedOut({ check: { run: 'python3 /s/wrap.py own' }, signIns: [SIGN_IN] })).toEqual(SIGN_IN)
    expect(await watch.signedOut({ check: { run: 'df -h /' }, signIns: [SIGN_IN] })).toBeUndefined()
    expect(await watch.signedOut({ check: { run: 'bash /home/u/missing.sh' }, signIns: [SIGN_IN] })).toBeUndefined()
  })

  it('follows a script named beside its wrapper, however the wrapper finds its own folder', async () => {
    const wrappers = {
      'dirname $0': 'exec python3 "$(dirname "$0")/check.py"\n',
      'quoted dirname': 'exec python3 "$(dirname "$0")"/check.py\n',
      'BASH_SOURCE': 'exec python3 "$(dirname "${BASH_SOURCE[0]}")/check.py"\n',
      'a folder variable': 'here=$(cd "$(dirname "$0")" && pwd)\nexec python3 "$here/check.py"\n',
      'a braced variable': 'exec python3 "${DIR}/check.py"\n',
      'a joined name': '#!/usr/bin/env python3\nrun([sys.executable, os.path.join(HERE, "check.py")])\n',
      'a name joined to a nested folder': '#!/usr/bin/env python3\nrun([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), \'check.py\')])\n',
      'cd and pwd': 'exec python3 "$(cd "$(dirname "$0")" && pwd)/check.py"\n',
      'readlink': 'exec python3 "$(dirname "$(readlink -f "$0")")/check.py"\n',
      'a trimmed $0': 'exec python3 "${0%/*}/check.py"\n',
      'cd then ./': 'cd "$(dirname "$0")" && exec ./check.py\n',
      'an f-string': '#!/usr/bin/env python3\nrun([sys.executable, f"{HERE}/check.py"])\n',
      'a pathlib name': '#!/usr/bin/env python3\nrun([sys.executable, str(HERE / "check.py")])\n',
    }
    for (const [how, text] of Object.entries(wrappers)) {
      const { io } = fakeIo({ '/home/u/t/check.sh': text, '/home/u/t/check.py': 'run(["planted-tool", "read"])\n' }, { 'probe-work': 1 })
      expect(await createSignInWatch(io).signedOut({ check: { run: 'bash ~/t/check.sh' }, signIns: [SIGN_IN] }), how).toEqual(SIGN_IN)
    }
    // A name it only mentions is another check's file, never followed.
    for (const text of ['PEERS = ["check.py", "disk.py"]\n', '# replaces the old "check.py"\n', 'pgrep -f "check.py"\n']) {
      const { io } = fakeIo({ '/home/u/t/disk.py': text, '/home/u/t/check.py': 'planted-tool\n' }, { 'probe-work': 1 })
      expect(await createSignInWatch(io).signedOut({ check: { run: 'python3 ~/t/disk.py' }, signIns: [SIGN_IN] }), text).toBeUndefined()
    }
    // Text with no closing bracket stays cheap to read.
    const unclosed = (n: number) => '$(dirname '.repeat(5 * n) + 'join(a'.repeat(2 * n)
    expect(await growth(unclosed, (text) => scriptPathsOf(text, { home: '/home/u', cwd: '/w', dir: '/s' }), 1_000)).toBeLessThan(3)
    // Only a file that is there counts toward the cap: names that are no file never push the real one out.
    const noise = Array.from({ length: 30 }, (_, i) => `curl "https://x.test" "/api/v${i}/items"`).join('\n')
    const { io } = fakeIo({ '/home/u/t/check.sh': `${noise}\nexec python3 "$(dirname "$0")/check.py"\n`, '/home/u/t/check.py': 'planted-tool\n' }, { 'probe-work': 1 })
    expect(await createSignInWatch(io).signedOut({ check: { run: 'bash ~/t/check.sh' }, signIns: [SIGN_IN] })).toEqual(SIGN_IN)
  })

  it(`reads at most ${SCRIPT_FILES_MAX} files of one check, each once while unchanged`, async () => {
    const chain: Record<string, string> = {}
    for (let i = 0; i < 20; i++) chain[`/s/${i}.sh`] = Array.from({ length: 20 }, (_, j) => `sh /s/${j}.sh`).join('\n')
    const { io, reads } = fakeIo(chain, { 'probe-work': 1 })
    const watch = createSignInWatch(io)
    expect(await watch.signedOut({ check: { run: 'sh /s/0.sh' }, signIns: [SIGN_IN] })).toBeUndefined()
    expect(reads.length).toBeLessThanOrEqual(SCRIPT_FILES_MAX)
    const n = reads.length
    await watch.signedOut({ check: { run: 'sh /s/0.sh' }, signIns: [SIGN_IN] })
    expect(reads.length).toBe(n)
  })
})

describe('when a sign-in is out', () => {
  it('only an exit of 1 is signed out: a timeout, a failed start or another code is unknown', async () => {
    expect(signInStateOf({ exitCode: 0 })).toBe('in')
    expect(signInStateOf({ exitCode: 1 })).toBe('out')
    expect(signInStateOf({ exitCode: 2 })).toBe('unknown')
    expect(signInStateOf({ exitCode: 1, timedOut: true })).toBe('unknown')
    expect(signInStateOf({ exitCode: null })).toBe('unknown')
    for (const e of [0, 2, 127, 'throw', 'timeout'] as const) {
      const { io } = fakeIo({}, { 'probe-work': e })
      expect(await createSignInWatch(io).signedOut({ check: { run: 'planted-tool read' }, signIns: [SIGN_IN] }), String(e)).toBeUndefined()
    }
  })

  it(`probes once per ${SIGN_IN_FRESH_MS / 60_000} minutes per command, and only for a check that uses it`, async () => {
    const exits: Record<string, number> = { 'probe-work': 1 }
    const { io, clock, probes } = fakeIo({}, exits)
    const watch = createSignInWatch(io)
    const def = { check: { run: 'planted-tool read' }, signIns: [SIGN_IN] }
    await Promise.all([watch.signedOut(def), watch.signedOut(def), watch.signedOut(def)])
    await watch.signedOut({ check: { run: 'df -h' }, signIns: [SIGN_IN] })
    expect(probes).toEqual(['probe-work'])
    exits['probe-work'] = 0
    clock.now += SIGN_IN_FRESH_MS - 1
    expect(await watch.signedOut(def)).toEqual(SIGN_IN)
    clock.now += 1
    expect(await watch.signedOut(def)).toBeUndefined()
    expect(probes).toHaveLength(2)
  })

  it('the reason names the sign-in, and the failed run when there was one', () => {
    expect(signedOutReason('The work sign-in')).toBe('The work sign-in is signed out on this host, so this check read nothing')
    expect(signedOutReason('The work sign-in', 'exit 1: boom')).toContain('(its run failed: exit 1: boom)')
  })
})

describe('the wire', () => {
  it('a malformed sign-in is dropped, never the def; the host keeps the rest', () => {
    expect(validateSignIns([
      SIGN_IN,
      { name: '', check: 'x', uses: ['abc'] },
      { name: 'no words', check: 'x', uses: ['ab'] },
      { name: 'no check', check: ' ', uses: ['abcd'] },
      'junk',
    ])).toEqual([SIGN_IN])
    expect(validateSignIns('junk')).toBeUndefined()
    // One def's sign-ins stay small: past the byte budget the rest are dropped.
    const big = Array.from({ length: 8 }, (_, i) => ({ name: `s${i}`, check: 'x'.repeat(1_900), uses: ['abc'] }))
    expect(validateSignIns(big)!.length).toBe(4)
    const raw = { id: 't1', name: 'w', everyMs: 60_000, check: { run: 'x' }, takesUnreadable: true, signIns: [SIGN_IN, { bad: 1 }] }
    const v = validateTriggerDef(raw)
    expect(v.ok && v.def.signIns).toEqual([SIGN_IN])
    // Without takesUnreadable the field is never kept: the run it turns is an unreadable one.
    const off = validateTriggerDef({ ...raw, takesUnreadable: undefined })
    expect(off.ok && off.def.signIns).toBeUndefined()
  })

  it('the set hash moves with the sign-ins, and a def without them keeps the hash it had', () => {
    const base: TriggerDef = { id: 't1', name: 'w', everyMs: 60_000, check: { run: 'x', timeoutSeconds: 60 }, takesUnreadable: true }
    expect(signInsKey(undefined)).toEqual([])
    expect(triggersSetHash([{ ...base, signIns: [SIGN_IN] }])).not.toBe(triggersSetHash([base]))
    expect(triggersSetHash([{ ...base, signIns: [{ ...SIGN_IN, check: 'other' }] }])).not.toBe(triggersSetHash([{ ...base, signIns: [SIGN_IN] }]))
  })

  it('the server sends the sign-ins of the def\'s host, only while it reads unreadable reports', () => {
    const job = {
      id: 'r-1', name: 'Review watch', enabled: true, schedule: { kind: 'every', everyMs: 600_000 },
      executor: { type: 'session', config: { target: 't-1', prompt: 'p' } },
      check: { run: 'bash check.sh', host: 'devhost' }, state: {},
    } as unknown as CheckJob
    setTriggerSignIns([
      { ...SIGN_IN, hosts: ['devhost'] },
      { name: 'Another host', check: 'p2', uses: ['other-tool'], hosts: ['elsewhere'] },
      { name: 'Names no host', check: 'p3', uses: ['any-tool'] } as never,
      { name: 'This machine and devhost', check: 'p4', uses: ['any-tool'], hosts: ['__local__', 'devhost'] },
      { name: 'Its own watcher', check: 'p5', uses: ['any-tool'], hosts: ['devhost', '__local__'], except: ['r-1'] },
    ])
    expect(checkDefOf(job).signIns?.map((s) => s.name)).toEqual(['The work sign-in', 'This machine and devhost'])
    expect(signInsForHost('__local__')?.map((s) => s.name)).toEqual(['This machine and devhost', 'Its own watcher'])
    setTriggerSignIns([])
    expect(checkDefOf(job).signIns).toBeUndefined()
  })

  it('a check saved under another name of the same machine gets that machine\'s sign-ins', () => {
    const job = (id: string, host: string) => ({
      id, name: id, enabled: true, schedule: { kind: 'every', everyMs: 600_000 },
      executor: { type: 'session', config: { target: 't-1', prompt: 'p' } }, check: { run: 'bash check.sh', host }, state: {},
    }) as unknown as CheckJob
    setTriggerSignIns([{ ...SIGN_IN, hosts: ['devhost'] }])
    // One set per machine, pushed for every alias that reaches it: no def of it may miss the sign-in.
    for (const aliases of [['devhost', 'old-devhost'], ['old-devhost', 'devhost']]) {
      const { triggers } = compileTriggerDefs([job('a', 'devhost'), job('b', 'old-devhost'), job('c', 'elsewhere')], aliases).payload
      expect(triggers.map((t) => [t.id, t.signIns?.map((s) => s.name)])).toEqual([['a', [SIGN_IN.name]], ['b', [SIGN_IN.name]]])
    }
    // Another machine's checks still get none.
    expect(compileTriggerDefs([job('c', 'elsewhere')], 'elsewhere').payload.triggers[0]!.signIns).toBeUndefined()
    setTriggerSignIns([])
  })
})
