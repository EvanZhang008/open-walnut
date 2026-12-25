/**
 * What the Mac rehearsal judges from text the Mac printed (scripts/leader-switch/mac-judge.ts), fed saved-shape output
 * (tests/helpers/mac-fixtures.ts): the gate (go, WAIT, refuse), the production snapshot, the deploy shape (VOID) against any
 * other change (ABORT), dialogs, host_exec answers. Red controls first: each refusal and each wait has its own.
 * What only the Mac shows: that the real output has these shapes (the read-only dry run S1).
 */
import { describe, expect, it } from 'vitest'
import { dialogNamesInComm, dialogShaped, judgeDeploy, judgeHostExecAnswer, judgeMacGate, KEYCHAIN_WAITS_S, newDialogs, parseDeployShape, parseGate, parseSections, portsHeld, productionVerdict, snapshotFromRows } from '../../scripts/leader-switch/mac-judge.js'
import { parsePs } from '../../scripts/leader-switch/mac-proc.js'
import { macKnownPatterns } from '../../scripts/leader-switch/mac-written.js'
import { gateText, GIB, PS_PROD } from '../helpers/mac-fixtures.js'

const gate = (g = {}) => parseGate(gateText(g))

describe('parseGate', () => {
  it('reads every part of a gate output', () => {
    const f = gate()
    expect(f).toMatchObject({ os: 'Darwin', arch: 'arm64', ncpu: 14, load1: 3.5, pressure: 1, home: '/Users/sam', uid: 501, rootExists: false, hostKeyKnown: true, cltPath: '/Library/Developer/CommandLineTools' })
    expect(f.idlePct).toBeCloseTo(92.7)
    expect(f.memAvailBytes).toBe((400000 + 300000 + 20000) * 16384)
    expect(f.diskAvailBytes).toBe(300000000 * 1024)
    expect(f.tools.codesign).toBe(true)
    expect(f.listeners.map((l) => l.addr)).toContain('127.0.0.1:3456')
    expect(f.rows).toHaveLength(5)
    expect(f.holdFile).toBeNull()
  })
  it('reads the Mac\'s ephemeral port range (the plan\'s range must hold it), and null for a gate from before it or a nonsense one', () => {
    expect(gate().ephemeral).toEqual([49152, 65535])
    expect(gate({ ephemeral: '32768\n60999' }).ephemeral).toEqual([32768, 60999])
    expect(gate({ ephemeral: null }).ephemeral).toBeNull()
    expect(gate({ ephemeral: '' }).ephemeral).toBeNull()
    expect(gate({ ephemeral: '65535\n49152' }).ephemeral).toBeNull()
  })
  it('lists no unread ps line for a normal output, and every line it cannot read', () => {
    expect(gate().psUnread).toEqual([])
    const raw = gateText().replace('@@ comm', '  77 1 Thu Dec  4 13:33\n  garbage line\n@@ comm')
    expect(parseGate(raw).psUnread.map((l) => l.trim())).toEqual(['77 1 Thu Dec  4 13:33', 'garbage line'])
  })
  it('splits sections and ignores text before the first one', () => {
    expect([...parseSections('junk\n@@ a\n1\n2\n@@ b\n3\n').entries()]).toEqual([['a', '1\n2'], ['b', '3']])
  })
})

describe('judgeMacGate', () => {
  it('refuses when a ps line could not be read (a snapshot would miss that process)', () => {
    const v = judgeMacGate(parseGate(gateText().replace('@@ comm', '  garbage line\n@@ comm')))
    expect(v.verdict).toBe('refuse')
    expect(v.refuse.join('\n')).toMatch(/1 ps line\(s\) could not be read, e\.g\. garbage line/)
  })
  it('leaves the gate\'s own processes out of "another run" (its host_exec job names walnut-pw in its text), not a sibling', () => {
    const t = (pid: number, ppid: number, cmd: string) => `${pid} ${ppid} Thu Dec  4 13:33:50 2026 501 ?? ${cmd}`
    const ps = [
      t(300, 1, '/Applications/Walnut.app/Contents/MacOS/daemon'),
      t(310, 300, "/bin/sh -c x=$1; shift sec pwlease; [ -d \"${d}walnut-pw-lease\" ]"),
      t(311, 310, "/bin/bash -c sec pwlease; [ -d \"${d}walnut-pw-lease\" ]"),
      t(312, 311, 'ps -ax -o pid= -o ppid= -o lstart= -o uid= -o tty= -o command= walnut-pw'),
      t(320, 300, 'bun run test:quick'),
    ].join('\n')
    const raw = (self: string) => gateText({ ps }).replace('@@ now_ms', `@@ self\n${self}\n@@ now_ms`)
    const v = judgeMacGate(parseGate(raw('311')))
    // The sibling under the same daemon (pid 320) is somebody's run: it still waits; the gate's own 310, 311, 312 do not.
    expect(v.wait).toEqual(['another run is going: pid 320 bun run test:quick'])
    expect(judgeMacGate(parseGate(raw('311').replace(/\n.*bun run test:quick/, ''))).verdict).toBe('go')
    // Without the self part (an older gate output) nothing is left out: the control.
    expect(judgeMacGate(parseGate(gateText({ ps }))).wait.map((w) => w.split(' ')[5])).toEqual(['310', '311', '312', '320'])
  })
  it('waits, with ssh\'s own words, when the gate\'s BatchMode ssh to clouddev fails (the first real run stopped at S3 on it)', () => {
    const f = gate({ reach: 'rc 255\nssh: Could not resolve hostname newdev: nodename nor servname provided, or not known' })
    expect(f.reach).toEqual({ rc: 255, last: 'ssh: Could not resolve hostname newdev: nodename nor servname provided, or not known' })
    const v = judgeMacGate(f)
    expect(v.verdict).toBe('wait')
    expect(v.wait.join('\n')).toMatch(/BatchMode ssh to the clouddev alias failed \(exit 255: ssh: Could not resolve hostname newdev/)
    // The 30 s alarm (SIGALRM, exit 142) is named as such; an empty last line is left out.
    expect(judgeMacGate(gate({ reach: 'rc 142' })).wait.join('\n')).toMatch(/failed \(no answer in 30 s\): the ssh master/)
    // The control: a probe that got through goes, and a gate from before the probe (no reach part) is judged as before.
    expect(judgeMacGate(gate({ reach: 'rc 0\n' })).verdict).toBe('go')
    expect(gate({ reach: null }).reach).toBeNull()
    expect(judgeMacGate(gate({ reach: null })).verdict).toBe('go')
  })
  it('says go for a quiet Mac', () => { expect(judgeMacGate(gate())).toMatchObject({ verdict: 'go', refuse: [], wait: [] }) })
  const refuses: Array<[string, Record<string, unknown>, RegExp]> = [
    ['not macOS', { os: 'Linux' }, /not macOS/],
    ['an x86 Mac', { arch: 'x86_64' }, /arm64/],
    ['a root that exists', { rootExists: true }, /root exists/],
    ['the hold file', { hold: 'asleep' }, /hold exists: asleep/],
    ['night-quiet at 23:00', { night: true, hour: 23 }, /night-quiet/],
    ['night-quiet at 07:00', { night: true, hour: 7 }, /night-quiet/],
    ['no Command Line Tools', { clt: false }, /Command Line Tools/],
    ['no sandbox-exec', { tools: { 'sandbox-exec': false } }, /sandbox-exec/],
    ['an unknown ssh host key', { hostkey: 0 }, /host key/],
    ['2 GiB of memory', { freePages: 50000 }, /memory available/],
    ['8 GiB of disk', { diskKb: 8 * 1024 * 1024 }, /9 GiB/],
  ]
  it.each(refuses)('refuses %s', (_n, spec, re) => {
    const v = judgeMacGate(gate(spec))
    expect(v.verdict).toBe('refuse')
    expect(v.refuse.join(' ')).toMatch(re)
  })
  it('night-quiet at 14:00 and a hold-free Mac are fine (the rule is the night only)', () => { expect(judgeMacGate(gate({ night: true, hour: 14 })).verdict).toBe('go') })
  const waits: Array<[string, Record<string, unknown>, RegExp]> = [
    ['a load of 16 per core with little idle CPU', { load: 231, ncpu: 14, idle: 12 }, /12% of the CPU is idle/],
    ['under 20% idle CPU', { idle: 12 }, /idle/],
    ['memory pressure warn', { pressure: 2 }, /pressure/],
    ['a Playwright lease held', { pwlease: 'lease-3457.json' }, /Playwright lease/],
    ['the iOS simulator lock held', { simlock: '4242 ios-fleet' }, /simulator lock/],
    ['an xcodebuild of the iOS line', { ps: `${PS_PROD}\n  400   1 Thu Dec  4 10:00:00 2026   501 ??       /usr/bin/xcodebuild test -scheme Walnut` }, /another run/],
    ['a vitest run', { ps: `${PS_PROD}\n  401   1 Thu Dec  4 10:00:00 2026   501 ??       node /w/node_modules/vitest/vitest.mjs run` }, /another run/],
    ['a simctl boot', { ps: `${PS_PROD}\n  402   1 Thu Dec  4 10:00:00 2026   501 ??       xcrun simctl boot ABC` }, /another run/],
  ]
  it.each(waits)('WAITS for %s (never refuses, never pushes in)', (_n, spec, re) => {
    const v = judgeMacGate(gate(spec))
    expect(v.verdict).toBe('wait')
    expect(v.refuse).toEqual([])
    expect(v.wait.join(' ')).toMatch(re)
  })
  // 2026-12-24: a window went by on `walnut-cloud run` clients at 0% CPU (their command runs on clouddev). Rows: [pid, ppid, command].
  const others = (rows: Array<[number, number, string]>) => {
    const ps = rows.map(([pid, ppid, cmd]) => `  ${pid}  ${ppid} Thu Dec  4 10:00:00 2026   501 ??       ${cmd}`).join('\n')
    return judgeMacGate(gate({ ps: `${PS_PROD}\n${ps}` })).wait.map((w) => Number(/^another run is going: pid (\d+) /.exec(w)?.[1] ?? -1))
  }
  const CLIENT = '/bin/bash /Users/sam/.local/bin/walnut-cloud run ab12 --from /w -- bun run test:focus tests/a.test.ts'
  it.each<[string, Array<[number, number, string]>]>([
    ['the Mac side of walnut-cloud run', [[410, 1, CLIENT]]],
    ['its own copies and its ssh', [[410, 1, CLIENT], [411, 410, CLIENT], [412, 411, '/usr/bin/ssh devbox cd /w && bun run test:focus']]],
    ['the shell, the timeout and the session that wait for it', [[407, 1, '/Users/sam/.local/share/claude/versions/9.9.9 -p fix the vitest failure'], [408, 407, `-zsh -lc cd /w && timeout 900 ${CLIENT}`], [409, 408, `timeout 900 ${CLIENT}`], [410, 409, CLIENT]]],
    ['a client started by name, or by a shell with options', [[410, 1, 'walnut-cloud run ab12 -- bun run test'], [411, 1, 'bash -x walnut-cloud run ab12 -- bun run test']]],
    ['a shell of a Claude session that polls for a result', [[407, 1, 'claude -p --resume x'], [408, 407, '/bin/zsh -c while ! grep -q passed /tmp/playwright test.log; do sleep 5; done'], [409, 408, 'sleep 5']]],
    ['the same below another shell of the session', [[407, 1, '/Users/sam/.local/share/claude/versions/9.9.9 --resume x'], [408, 407, '/bin/zsh -c bash /w/wait.sh'], [409, 408, '/bin/bash -o pipefail -c until grep vitest /tmp/a; do sleep 5; done']]],
    ['a session whose prompt names a test, and readers of a test\'s log', [[407, 1, 'claude -p fix the vitest failure'], [408, 1, '/usr/bin/tail -f /tmp/vitest.log'], [409, 1, 'grep -c vitest /tmp/a']]],
  ])('does not wait for %s', (_n, rows) => { expect(others(rows)).toEqual([]) })
  it.each<[string, Array<[number, number, string]>, number[]]>([
    ['a real run beside a client', [[410, 1, CLIENT], [420, 1, 'bun run test:quick']], [420]],
    ['a real run below the session that also waits for a client', [[407, 1, '/Users/sam/.local/share/claude/versions/9.9.9 -p go'], [410, 407, CLIENT], [420, 407, 'bun run test:quick']], [420]],
    ['a shell between a build and its tests (no program of it names a run yet)', [[420, 1, '/bin/zsh -c cd /w && bun run build && bun run test'], [421, 420, 'node /w/node_modules/.bin/tsup']], [420]],
    ['the tests such a shell of a session runs, not the shell', [[407, 1, 'claude -p --resume x'], [408, 407, '/bin/zsh -c cd /w && bun run build && bun run test'], [420, 408, 'node /w/node_modules/vitest/vitest.mjs run']], [420]],
    ['a script a session runs by name', [[407, 1, 'claude -p --resume x'], [420, 407, '/bin/bash /w/scripts/run-ui-tests.sh -c a']], [420]],
    ['a program whose path only holds a reader\'s or a session\'s name', [[420, 1, '/w/claude/node_modules/.bin/vitest run'], [421, 1, 'node /w/cat /w/node_modules/vitest/vitest.mjs']], [420, 421]],
    ['an ssh client with no walnut-cloud above it', [[420, 1, '/usr/bin/ssh devbox cd /w && bun run test']], [420]],
    ['a script run by name', [[420, 1, '/bin/bash /w/scripts/run-ui-tests.sh -c a']], [420]],
    ['another walnut-cloud verb', [[420, 1, '/bin/bash /Users/sam/.local/bin/walnut-cloud webkit playwright test']], [420]],
    ['a program that only names the client later in its text', [[420, 1, 'bun run test:focus tests/walnut-cloud run ']], [420]],
  ])('still waits for %s', (_n, rows, pids) => { expect(others(rows)).toEqual(pids) })
  it('a load of 3 per core is not a wait (the Mac sits at 2 to 4 per core all day with the CPU idle)', () => { expect(judgeMacGate(gate({ load: 42, ncpu: 14 })).verdict).toBe('go') })
  // 2026-12-23: load 231 on 14 cores with 21% idle, nearly all of it threads of other programs; a load line would never have opened.
  it('a high load alone is not a wait while enough CPU is idle', () => {
    expect(judgeMacGate(gate({ load: 231, ncpu: 14, idle: 21 }))).toMatchObject({ verdict: 'go', wait: [] })
  })
  it('the load decides where the idle CPU could not be read', () => {
    const v = (load: number) => judgeMacGate({ ...gate({ load, ncpu: 14 }), idlePct: null })
    expect(v(231)).toMatchObject({ verdict: 'wait', wait: [expect.stringMatching(/could not be read, and load 231 on 14 cores is over 4 per core/)] })
    expect(v(42).verdict).toBe('go')
  })
  it('refuse beats wait', () => { expect(judgeMacGate(gate({ hold: 'x', idle: 5 })).verdict).toBe('refuse') })
  it('portsHeld names a made-up port a listener holds, and the production ports in any case', () => {
    const f = gate()
    expect(portsHeld(f, [50123, 41000])).toEqual([50123])
    expect(portsHeld(f, [3456, 3457, 3491, 41000])).toEqual([3456, 3457, 3491])
  })
})

describe('snapshotFromRows', () => {
  const rows = parsePs(PS_PROD)
  it('lists this account\'s Walnut-shaped processes with parents and kind, in the production-watch format', () => {
    const s = snapshotFromRows(rows, { uid: 501, selfPid: -1 })
    const lines = s.trim().split('\n')
    expect(lines.map((l) => l.split(' ')[0])).toEqual(['101', '102', '110', '200'])
    expect(lines[1]).toMatch(/^102 \d+ 101 \S+ service /)
    expect(lines[3]).toMatch(/ turn /)
  })
  it('leaves out another account\'s, the agent\'s own children, and what runs under the root or an also-folder', () => {
    expect(snapshotFromRows(rows, { uid: 502, selfPid: -1 })).toBe('')
    expect(snapshotFromRows(rows, { uid: 501, selfPid: 101 }).split('\n').map((l) => l.split(' ')[0])).not.toContain('102')
    const paths = new Map([[110, { cwd: '/private/tmp/wrb-x/code' }]])
    expect(snapshotFromRows(rows, { uid: 501, selfPid: -1, root: '/private/tmp/wrb-x', paths }).split('\n').map((l) => l.split(' ')[0])).not.toContain('110')
  })
})

describe('dialogs', () => {
  const base = parsePs('  1 1 Thu Dec  4 09:00:00 2026 501 ?? /System/Library/CoreServices/UserNotificationCenter.app/Contents/MacOS/UserNotificationCenter\n  2 1 Thu Dec  4 09:00:00 2026 501 ?? /usr/bin/vim')
  it('knows the programs that show a dialog or make sound by name, and nothing else', () => {
    const now = parsePs([
      '  1 1 Thu Dec  4 09:00:00 2026 501 ?? /System/Library/CoreServices/UserNotificationCenter.app/Contents/MacOS/UserNotificationCenter',
      '  9 1 Thu Dec  4 09:30:00 2026 501 ?? /System/Library/Frameworks/Security.framework/Versions/A/MachServices/SecurityAgent.bundle/Contents/MacOS/SecurityAgent',
      '  10 1 Thu Dec  4 09:31:00 2026 501 ?? /usr/bin/afplay /tmp/x.aiff',
      '  11 1 Thu Dec  4 09:32:00 2026 501 ?? /usr/bin/say hello',
      '  12 1 Thu Dec  4 09:33:00 2026 501 ?? /Users/sam/bin/securitylike-tool',
      '  13 1 Thu Dec  4 09:34:00 2026 501 ?? Install Command Line Developer Tools',
    ].join('\n'))
    const fresh = newDialogs(dialogShaped(base), dialogShaped(now)).map((d) => d.pid)
    expect(fresh).toEqual([9, 10, 11, 13])
  })
  it('a shell whose script text names such a program is none; the program it starts is, by its own row', () => {
    const now = parsePs([
      '  20 1 Thu Dec  4 09:30:00 2026 0 ?? /bin/bash -c \\012# Name: moduleStatus.sh\\012x=$(/usr/bin/security find-certificate -a)\\012/usr/bin/osascript -e y',
      '  21 20 Thu Dec  4 09:30:01 2026 0 ?? /usr/bin/security find-certificate -a',
      '  22 1 Thu Dec  4 09:30:02 2026 501 ?? /bin/zsh -lc /usr/bin/say hello',
      '  23 22 Thu Dec  4 09:30:02 2026 501 ?? say hello',
      '  24 1 Thu Dec  4 09:30:03 2026 501 ?? /bin/sh /opt/x/say hello',
    ].join('\n'))
    expect(newDialogs(dialogShaped(base), dialogShaped(now)).map((d) => d.pid)).toEqual([21, 23, 24])
    // A shell that becomes the program keeps its pid and start: it is new then, for the shell was in no baseline.
    const shell = parsePs('  25 1 Thu Dec  4 09:30:04 2026 501 ?? /bin/sh -c exec /usr/bin/say hello')
    const became = parsePs('  25 1 Thu Dec  4 09:30:04 2026 501 ?? /usr/bin/say hello')
    expect(newDialogs(dialogShaped(shell), dialogShaped(became)).map((d) => d.pid)).toEqual([25])
  })
  it('a security that reads and ends is none; one that waits for an answer is, and so is the window itself', () => {
    const rows = parsePs('  30 1 Thu Dec  4 09:30:00 2026 501 ?? /usr/bin/security find-generic-password -w\n  31 1 Thu Dec  4 09:30:00 2026 501 ?? /x/SecurityAgent.bundle/Contents/MacOS/SecurityAgent')
    const at = rows[0]!.start
    expect(dialogShaped(rows, at + 1).map((d) => d.pid)).toEqual([31])
    expect(dialogShaped(rows, at + KEYCHAIN_WAITS_S).map((d) => d.pid)).toEqual([30, 31])
    // One that says it starts well after the clock is not young.
    expect(dialogShaped(rows, at - KEYCHAIN_WAITS_S).map((d) => d.pid)).toEqual([30, 31])
    // With no time given nothing is young: it counts.
    expect(dialogShaped(rows).map((d) => d.pid)).toEqual([30, 31])
    const comm = [{ pid: 30, name: '/usr/bin/security' }, { pid: 31, name: '/x/SecurityAgent' }, { pid: 32, name: '/usr/bin/security' }]
    expect(dialogNamesInComm({ comm, rows, nowMs: (at + 1) * 1000 })).toEqual(['/x/SecurityAgent'])
    expect(dialogNamesInComm({ comm, rows, nowMs: (at + 60) * 1000 })).toEqual(['/usr/bin/security', '/x/SecurityAgent'])
  })
  it('a dialog process that was there at the gate is not new; a restarted one (new start) is', () => {
    const again = parsePs('  1 1 Thu Dec  4 09:00:00 2026 501 ?? /System/Library/CoreServices/UserNotificationCenter.app/Contents/MacOS/UserNotificationCenter')
    expect(newDialogs(dialogShaped(base), dialogShaped(again))).toEqual([])
    const restarted = parsePs('  1 1 Thu Dec  4 11:00:00 2026 501 ?? /System/Library/CoreServices/UserNotificationCenter.app/Contents/MacOS/UserNotificationCenter')
    expect(newDialogs(dialogShaped(base), dialogShaped(restarted))).toHaveLength(1)
  })
})

describe('the Mac deploy shape: VOID against ABORT', () => {
  const shapeText = [
    '# a deploy of the Mac production',
    'replaces {home}/.local/share/open-walnut/daemon/versions/*/daemon',
    'replaces {home}/.local/share/open-walnut/net/bin/walnut-net',
    'replaces /Applications/Walnut.app/Contents/MacOS/walnut-server',
    'helper /bin/bash deploy',
    'helper /usr/bin/git',
  ].join('\n')
  const shape = parseDeployShape(shapeText)
  const ctx = { home: '/Users/sam', uid: '501' }
  const snap = (ps: string) => snapshotFromRows(parsePs(ps), { uid: 501, selfPid: -1 })
  const before = snap(PS_PROD)
  // The deploy: server and daemon and walnut-net are replaced (new pids and starts), the CLI of a session under the old daemon goes.
  const during = snap([
    PS_PROD.split('\n').filter((l) => !/\b(101|102|110|200)\b.*(daemon|walnut-net|walnut-server|claude)/.test(l)).join('\n'),
    '  500     1 Thu Dec  4 11:00:00 2026   501 ??       /bin/bash /Users/sam/w/scripts/deploy.sh',
    '  501   500 Thu Dec  4 11:00:01 2026   501 ??       /usr/bin/git fetch',
  ].join('\n'))
  const after = snap([
    PS_PROD.split('\n').filter((l) => !/\b(101|102|110|200)\b.*(daemon|walnut-net|walnut-server|claude)/.test(l)).join('\n'),
    '  600     1 Thu Dec  4 11:02:00 2026   501 ??       /Users/sam/.local/share/open-walnut/daemon/versions/bbb222/daemon --service',
    '  601   600 Thu Dec  4 11:02:05 2026   501 ??       /Users/sam/.local/share/open-walnut/net/bin/walnut-net serve',
    '  610     1 Thu Dec  4 11:02:10 2026   501 ??       /Applications/Walnut.app/Contents/MacOS/walnut-server --port 3456',
  ].join('\n'))

  it('parses the file and refuses what is not a plain line', () => {
    expect(shape.helpers).toEqual([{ glob: '/bin/bash', word: 'deploy' }, { glob: '/usr/bin/git' }])
    for (const bad of ['replaces relative/x', 'replaces /a/../b', 'replaces /a/**/b', 'helper /bin/sh a b', 'frob /x', 'steady 90', '# only a note']) expect(() => parseDeployShape(bad)).toThrow()
  })
  it('the same snapshot is no change', () => { expect(productionVerdict(before, [before], shape, ctx).kind).toBe('same') })
  it('a session CLI of the person\'s own work coming and going is logged, never a change', () => {
    const moved = snap(`${PS_PROD}\n  777   1 Thu Dec  4 11:00:00 2026   501 ??       /usr/local/bin/claude --resume y`)
    expect(productionVerdict(before, [moved], null, ctx).kind).toBe('same')
  })
  it('a deploy during the run (replaced server, daemon and walnut-net, helpers running) is VOID', () => {
    const v = productionVerdict(before, [during], shape, ctx)
    expect(v.kind).toBe('void')
    expect(judgeDeploy(before, [during, after], shape, ctx, true).why).toEqual([])
    expect(productionVerdict(before, [during, after], shape, ctx, true).kind).toBe('void')
  })
  it('the same deploy with no shape file is an ABORT, and says why', () => {
    const v = productionVerdict(before, [during], null, ctx)
    expect(v.kind).toBe('abort')
    expect(v.why.join(' ')).toMatch(/no production-deploy shape/)
  })
  it('a deploy that already ended and came back by the last snapshot still counts as a change', () => { expect(productionVerdict(before, [during, after], shape, ctx, true).kind).toBe('void') })
  it('red: an unknown new process in the middle of a deploy makes it an ABORT, named', () => {
    const odd = snap(`${PS_PROD.split('\n').filter((l) => !/\b110\b/.test(l)).join('\n')}\n  900     1 Thu Dec  4 11:00:30 2026   501 ??       /Users/sam/bin/walnut-backup --now`)
    const v = productionVerdict(before, [odd], shape, ctx)
    expect(v.kind).toBe('abort')
    expect(v.why.join(' ')).toMatch(/new, not the deploy's shape.*walnut-backup/)
  })
  it('red: the server gone and nothing replaced it is an ABORT once final (it did not come back)', () => {
    const noServer = snap(PS_PROD.split('\n').filter((l) => !/\b110\b/.test(l)).join('\n'))
    const v = productionVerdict(before, [noServer], shape, ctx, true)
    expect(v.kind).toBe('abort')
    expect(v.why.join(' ')).toMatch(/walnut-server: 1 running before, 0 after/)
  })
  it('red: a process that is not a program the deploy replaces going away is an ABORT', () => {
    const noDaemonWorker = snap(PS_PROD.replace(/.*walnut-net serve/, '  102   101 Thu Dec  4 11:00:00 2026   501 ??       /Users/sam/other/walnut-thing --x'))
    expect(productionVerdict(before, [noDaemonWorker], shape, ctx).kind).toBe('abort')
  })
})

describe('a deploy is judged alike on a baseline with program paths and on later snapshots with them', () => {
  // The server is `node /Applications/.../server.js`: its program is only known from lsof (the gate's `paths` part).
  const ps = (pid: number, start: string) => `  ${pid}     1 ${start}   501 ??       node /Applications/Walnut.app/Contents/Resources/walnut-server.js`
  const lsof = (pid: number) => `p${pid}\nfcwd\nn/Applications/Walnut.app\nftxt\nn/Applications/Walnut.app/Contents/Frameworks/node\n`
  const shape = parseDeployShape('replaces /Applications/Walnut.app/Contents/Frameworks/node')
  const ctx = { home: '/Users/sam', uid: '501' }
  const b = parseGate(gateText({ ps: ps(110, 'Thu Dec  3 08:00:00 2026'), paths: lsof(110) }))
  const a = parseGate(gateText({ ps: ps(410, 'Thu Dec  4 11:00:00 2026'), paths: lsof(410) }))
  const before = snapshotFromRows(b.rows, { uid: 501, selfPid: -1, paths: b.paths })
  const after = snapshotFromRows(a.rows, { uid: 501, selfPid: -1, paths: a.paths })
  it('the gate carries the program path of each Walnut-shaped process', () => { expect(before).toContain(' /Applications/Walnut.app/Contents/Frameworks/node service ') })
  it('a replaced server is a VOID with the paths, and was an ABORT without them (the first word of the command is not the program)', () => {
    expect(productionVerdict(before, [after], shape, ctx, true).kind).toBe('void')
    const bare = (g: ReturnType<typeof parseGate>) => snapshotFromRows(g.rows, { uid: 501, selfPid: -1 })
    expect(productionVerdict(bare(b), [bare(a)], shape, ctx, true).kind).toBe('abort')
  })
})


describe('judgeHostExecAnswer: only Allow is a person\'s; every other prompt stops the run', () => {
  const stops: Array<[string, unknown]> = [
    ['may_prompt', { status: 409, error: 'may_prompt', message: 'ask the user, then pass allow_prompts' }],
    ['makes_sound', { status: 409, error: 'makes_sound' }],
    ['foreground_input', '409 foreground_input: a command that sends input to the front window'],
    ['screen_in_use', { refused: 'screen_in_use', exitCode: 97 }],
    ['screen_gate_files', { error: 'screen_gate_files' }],
    ['a run found at a dialog', { status: 'blocked', note: 'found waiting at a dialog' }],
    ['a plain 403', { code: 403, error: 'forbidden' }],
    ['the answer asking for allow_prompts', 'pass allow_prompts: true after asking the user'],
    ['an empty answer (a refusal that went to stderr)', ''],
    ['a failure with no known word', { ok: false, code: 'spawn_failed' }],
    ['a refusal in words the check does not know', { status: '409', error: 'Walnut refused: Keychain' }],
    ['a refusal as plain text', 'Error: 409 may prompt'],
    ['an object of an unknown shape', { hello: 'world' }],
    ['text that is not JSON', 'something happened'],
    ['a Keychain dialog named in the output of a failed call', { error: 'a Keychain dialog would appear' }],
  ]
  it.each(stops)('%s stops', (_n, a) => { expect(judgeHostExecAnswer(a).kind).toBe('stop') })
  it('the first call\'s 403 exec_grant_required is the one tap that is Evan\'s', () => { expect(judgeHostExecAnswer({ code: 403, error: 'exec_grant_required' }).kind).toBe('needs-allow') })
  it('429 busy is a wait, not a prompt', () => { expect(judgeHostExecAnswer({ code: 429, error: 'busy' }).kind).toBe('busy') })
  it('words in what the command printed (a process list with a Keychain agent, a pid 409) are not the host\'s answer', () => {
    expect(judgeHostExecAnswer({ exitCode: 0, output: '  409 1 /System/Library/CoreServices/CloudKeychainProxy\nmay_prompt in a log line' }).kind).toBe('ok')
  })
  it('429 in text or with a string code is busy too', () => { expect(judgeHostExecAnswer('HTTP 429: host_busy').kind).toBe('busy'); expect(judgeHostExecAnswer({ status: '429' }).kind).toBe('busy') })
  it('a success answer is fine: a finished call, a started job, a read of its output', () => {
    expect(judgeHostExecAnswer({ exitCode: 0, output: 'ok' }).kind).toBe('ok')
    expect(judgeHostExecAnswer({ jobId: 'j1', state: 'running' }).kind).toBe('ok')
    expect(judgeHostExecAnswer(JSON.stringify({ output: 'x', nextOffset: 4 })).kind).toBe('ok')
  })
})

describe('macKnownPatterns', () => {
  it('matches a regular file glob under /private/tmp, and refuses a glob anywhere else', () => {
    const [re] = macKnownPatterns('/private/tmp/com.apple.*/log.txt')
    expect(re!.test('/private/tmp/com.apple.x/log.txt')).toBe(true)
    expect(re!.test('/private/tmp/com.apple.x/y/log.txt')).toBe(false)
    expect(() => macKnownPatterns('/etc/*')).toThrow()
    expect(() => macKnownPatterns('/Users/../etc')).toThrow()
  })
  it('refuses a glob in a per-user temp folder (a run that took the system TMPDIR writes there, unrefused by the sandbox)', () => {
    expect(() => macKnownPatterns('/var/folders/*/*/T/tmp.*')).toThrow(/per-user temp folder/)
    expect(() => macKnownPatterns('/private/var/folders/*/*/T/x')).toThrow(/per-user temp folder/)
    expect(() => macKnownPatterns('/var/db/*')).toThrow()
  })
})
void GIB

describe('one run only (Evan: "run it once"): a VOID or an ABORT stops, nothing starts it again', () => {
  it('has no ledger, no steady wait and no rerun in the judge', async () => {
    const m = await import('../../scripts/leader-switch/mac-judge.js')
    for (const gone of ['ledgerAdd', 'ledgerRefusal', 'readLedger', 'MAX_VOIDS', 'steadyFor']) expect(gone in m).toBe(false)
    expect(() => parseDeployShape('replaces /a/b\nsteady 90')).toThrow(/production-deploy line/)
  })
  it('the rehearsal driver refuses the old --real-void-ledger flag instead of keeping a rerun count', async () => {
    const { spawnSync } = await import('node:child_process')
    const path = await import('node:path')
    const r = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../../scripts/leader-switch-rehearsal.ts'), '/tmp/none', '--remote', '--real-dial', 'mac', '--real-plan', '/nonexistent', '--real-token-file', '/nonexistent', '--real-gate', '/nonexistent', '--real-evidence', '/nonexistent/e', '--real-void-ledger', '/tmp/x', '--only', 'mac-shaped'], { encoding: 'utf8', timeout: 60_000 })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('--real-void-ledger is gone')
  })
})
