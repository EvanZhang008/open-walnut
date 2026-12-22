/**
 * Every Mac judgement is made on the Mac; only whitelisted fields leave it (the VP's rule of 12-22: the user's data never sits on
 * clouddev). Synthetic Mac output with user-shaped content planted in it (a task UUID, a short task id, a path under a task folder,
 * a Claude Code command with its prompt text, a document title) goes through each payload that is sent back: the gate's facts
 * (mac-gate-facts.ts, real/mac/gate-facts.ts), the agent's watch (mac-watch.ts), the dialed-in agent's other answers
 * (agent-dial-policy.ts) and the Mac evidence judge's printed lines (real/mac/judge-evidence.ts). A key outside each payload's
 * exported whitelist, or any planted string, in what is sent back fails. Nothing here is read from any machine: all synthetic.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { GATE_CHECK_KEYS, GATE_CLOCK_KEYS, GATE_FACTS_KEYS, GATE_RUNNER_KEYS, describeChecks, factsClockRefusal, gateFactsOf, readGateFacts } from '../../scripts/leader-switch/mac-gate-facts.js'
import { DIALOG_KEYS, MAC_GATE_IN_ROOT, WATCH_ANSWER_KEYS, WATCH_PROC_KEYS, macWatch, versionOf, watchLines, type WatchMachine } from '../../scripts/leader-switch/mac-watch.js'
import { DIAL_PIDS, DIAL_PLAIN, DIAL_READS, dialAnswer, dialRefusal } from '../../scripts/leader-switch/agent-dial-policy.js'
import { OPS, WRITES } from '../../scripts/leader-switch/machine-ops.js'
import { judgeMacEvidence } from '../../scripts/leader-switch/mac-evidence.js'
import { snapshotFromRows } from '../../scripts/leader-switch/mac-judge.js'
import { parsePs } from '../../scripts/leader-switch/mac-proc.js'
import { gateText, PS_PROD } from '../helpers/mac-fixtures.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const MAC = path.join(REPO, 'scripts/leader-switch/real/mac')
const made: string[] = []
const tmp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mjm-'))); made.push(d); return d }
afterAll(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }) })

/** What must never leave the Mac: each is planted in the synthetic output below. */
const UUID = '3f2a9c1e-7b4d-4e8a-9c21-5d6e7f8a9b0c'
const SHORT = 'mabc1234-1f2e'
const TASK_PATH = `/Users/x/.local/state/open-walnut/tasks/${UUID}/work`
const PROMPT = 'secret words of the person'
const TITLE = 'Quarterly Plan Draft'
const PLANTED = [UUID, SHORT, TASK_PATH, PROMPT, TITLE, 'append-system-prompt']

const row = (pid: number, ppid: number, cmd: string, start = 'Thu Dec  3 09:00:00 2026', tty = '??') => `  ${pid}  ${ppid} ${start}   501 ${tty}       ${cmd}`
/** The production (PS_PROD, its home /Users/x) and the person's work, every shape of it planted. */
const PROD = PS_PROD.replaceAll('/Users/sam', '/Users/x')
const PERSON = [
  row(400, 1, `/Users/x/.local/share/claude/versions/2.1.0 --append-system-prompt "${PROMPT}" --resume ${UUID} --task ${SHORT}`),
  row(401, 400, `/bin/zsh -c source ${TASK_PATH}/.env && cd ${TASK_PATH} && bun run test`),
  row(402, 1, `/usr/bin/osascript -e display dialog "${TITLE}"`),
  row(403, 1, `/usr/bin/vim ${TASK_PATH}/${TITLE}.md`, 'Thu Dec  3 09:00:00 2026', 'ttys002'),
  row(404, 1, `bash /Users/x/.local/share/walnut-clouddev/walnut-cloud deploy 916452676a ${UUID}`),
].join('\n')
const GATE = gateText({
  home: '/Users/x', ps: `${PROD}\n${PERSON}`, root: '/private/tmp/wrb-ab12cd',
  hold: `do not disturb: ${TITLE} (${UUID})`, runner: `2026-12-03T09:00:00Z deploying 916452676a for ${SHORT}`,
  pwlease: `${TASK_PATH}/lease`, simlock: `${TITLE} ${UUID}`, reach: `rc 255\nssh: Could not resolve hostname for ${TASK_PATH}`,
  launchctl: `501\t0\tcom.openwalnut.daemon\n-\t0\tapplication.com.example.${SHORT}`, paths: `p400\nfcwd\nn${TASK_PATH}\nftxt\nn/Users/x/.local/share/claude/versions/2.1.0`,
  comm: `400 claude\n402 osascript\n403 ${TITLE}`, listeners: 'p110\nn127.0.0.1:3456\nn*:3457\np101\nn127.0.0.1:50123\np400\nn127.0.0.1:41999',
})

/** Every key path of a JSON value, arrays as `[]` (so a new key at any depth is seen). */
function keyPaths(v: unknown, at = ''): string[] {
  if (Array.isArray(v)) return v.flatMap((x) => keyPaths(x, `${at}[]`))
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => [`${at}${at ? '.' : ''}${k}`, ...keyPaths(x, `${at}${at ? '.' : ''}${k}`)])
  return []
}
const noPlanted = (sent: string) => { for (const p of PLANTED) expect(sent, `planted "${p}" was sent back`).not.toContain(p) }

describe('the gate\'s facts: judged on the Mac, whitelisted keys only', () => {
  const facts = gateFactsOf(GATE, { task: 'b6fd2d93-10e7', run: 'ab12cd' })
  it('holds no key outside the exported whitelist, at any depth', () => {
    const allowed = new Set([...GATE_FACTS_KEYS, ...GATE_CHECK_KEYS.map((k) => `checks[].${k}`), 'checks[]', ...GATE_CLOCK_KEYS.map((k) => `clock.${k}`), ...GATE_RUNNER_KEYS.map((k) => `runner.${k}`), 'ephemeral[]', 'listenPorts[]', 'checks[].pids[]'])
    for (const k of keyPaths(facts)) expect(allowed.has(k.replace(/\[\]$/, '[]')) || allowed.has(k), `key ${k} is outside the whitelist`).toBe(true)
    expect(Object.keys(facts).sort()).toEqual([...GATE_FACTS_KEYS].sort())
  })
  it('carries none of the planted command lines, paths, titles or task ids, though the checks that read them failed', () => {
    noPlanted(JSON.stringify(facts))
    expect(facts.verdict).toBe('refuse')
    // The checks that quoted those texts before carry their name and, at most, pids and numbers.
    expect(describeChecks(facts, 'refuse')).toContain('no-hold-file')
    expect(describeChecks(facts, 'wait')).toEqual(expect.arrayContaining(['no-other-run (pid 401)', 'no-deploy-under-way (pid 404)', 'ssh-reach (255)', 'playwright-lease (1)', 'simulator-lock']))
    expect(facts.listenPorts).toEqual([3456, 3457, 41999, 50123])
    expect(facts.home).toBe('/Users/x')
    expect(facts.root).toBe('/private/tmp/wrb-ab12cd')
    expect(facts.gateSha256).toBe(createHash('sha256').update(GATE).digest('hex'))
    // Every string value is one of the payload's own words, a check name, the home, the root or the digest: never free text of the Mac.
    const strings = JSON.stringify(facts).match(/"(?:[^"\\]|\\.)*"/g)!.map((x) => JSON.parse(x) as string)
    for (const x of strings) expect(x, x).toMatch(/^(?:[a-zA-Z0-9-]+|\/Users\/x|\/private\/tmp\/wrb-ab12cd|[0-9a-f]{64})$/)
  })
  it('a root or home of any other shape is not carried (only a stage\'s /private/tmp/wrb-<run> and a plain absolute home)', () => {
    const f = gateFactsOf(gateText({ root: TASK_PATH, home: `/Users/x/${PROMPT}` }))
    expect(f.root).toBeNull()
    expect(f.home).toBe('')
    noPlanted(JSON.stringify(f))
  })
  it('real/mac/gate-facts.ts prints exactly that one JSON line from a file, and refuses a file that is no gate output', () => {
    const d = tmp()
    fs.writeFileSync(path.join(d, 'gate.txt'), GATE)
    const r = spawnSync(process.execPath, [path.join(MAC, 'gate-facts.ts'), path.join(d, 'gate.txt'), '--task', 'b6fd2d93-10e7', '--run', 'ab12cd'], { encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(r.stdout)).toEqual(facts)
    noPlanted(r.stdout + r.stderr)
    fs.writeFileSync(path.join(d, 'other.txt'), `${PROMPT}\n`)
    const bad = spawnSync(process.execPath, [path.join(MAC, 'gate-facts.ts'), path.join(d, 'other.txt')], { encoding: 'utf8' })
    expect(bad.status).toBe(2)
    noPlanted(bad.stdout + bad.stderr)
  })
  it('clouddev reads it back, and refuses a raw gate output and a key outside the whitelist', () => {
    const back = readGateFacts(JSON.stringify(facts))
    expect(back).toEqual({ facts })
    expect(readGateFacts(GATE)).toEqual({ why: expect.stringMatching(/^this is gate\.sh's raw output/) })
    expect(readGateFacts(JSON.stringify({ ...facts, rows: [] }))).toEqual({ why: 'keys outside the gate facts\' whitelist: rows' })
    expect(readGateFacts(JSON.stringify({ ...facts, checks: [{ name: 'x', ok: false, kind: 'wait', text: PROMPT }] }))).toEqual({ why: 'keys outside the gate facts\' whitelist: checks[0].text' })
    expect(readGateFacts(JSON.stringify({ ...facts, checks: [{ name: TITLE, ok: false, kind: 'wait' }] }))).toEqual({ why: expect.stringMatching(/checks is missing or not of their kind/) })
  })
  it('the clock refusal is judged from the facts as the gate\'s own would be (no zone: refused; a good zone: none)', () => {
    expect(factsClockRefusal(gateFactsOf(gateText({ tz: null })))).toMatch(/^the gate printed no time zone of the Mac/)
    expect(factsClockRefusal(gateFactsOf(gateText({ tz: '+0000' })))).toMatch(/offset but no zone/)
    expect(factsClockRefusal(gateFactsOf(gateText()))).toBeNull()
  })
  it('gate.sh prints nothing of the Mac: without an absolute OUT it refuses before it reads anything, and its first part comes after the redirect', () => {
    const r = spawnSync('sh', [path.join(MAC, 'gate.sh')], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: tmp() } })
    expect(r.status).toBe(2)
    expect(r.stdout).toBe('gate: refused: OUT=<an absolute file on this Mac> is required (the gate\'s output never leaves the Mac)\n')
    const text = fs.readFileSync(path.join(MAC, 'gate.sh'), 'utf8')
    expect(text.indexOf('exec 3>&1 >"$OUT" || exit 2')).toBeGreaterThan(0)
    expect(text.indexOf('exec 3>&1 >"$OUT"')).toBeLessThan(text.indexOf('\nsec '))
    expect(text.match(/>&3/g)).toEqual(['>&3'])
    expect(text).toContain('echo "gate: written to $OUT" >&3')
  })
})

describe('the agent\'s watch: production and dialogs judged on the Mac, whitelisted fields only', () => {
  // The person's work without a deploy under way (a deploy in the before is never `same`: productionVerdict).
  const WORK = PERSON.split('\n').filter((l) => !l.includes('walnut-cloud deploy')).join('\n')
  const GATE_W = gateText({ home: '/Users/x', ps: `${PROD}\n${WORK}`, root: '/private/tmp/wrb-ab12cd', paths: `p400\nfcwd\nn${TASK_PATH}`, listeners: 'p110\nn127.0.0.1:3456\nn*:3457\np101\nn127.0.0.1:50123' })
  /** A synthetic Mac: its process rows now (settable), its listeners, and what the watch keeps in the root (on the Mac). */
  function mac(gate: string | null) {
    let rows = parsePs(`${PROD}\n${WORK}`)
    const kept: Record<string, string> = {}
    const m: WatchMachine = {
      root: '/private/tmp/wrb-ab12cd', uid: 501,
      snapshot: () => snapshotFromRows(rows, { uid: 501, selfPid: -1 }),
      rows: () => rows,
      listening: (pids) => new Set(pids.filter((p) => p === 110 || p === 101)),
      gate: () => gate,
      keep: (name, text, append) => { kept[name] = append ? (kept[name] ?? '') + text : text },
    }
    return { m, kept, set: (text: string) => { rows = parsePs(text) } }
  }
  const sha = createHash('sha256').update(GATE_W).digest('hex')
  const sent = (v: unknown) => JSON.stringify(v)
  const checkKeys = (a: unknown) => {
    expect(Object.keys(a as object).sort()).toEqual([...WATCH_ANSWER_KEYS].sort())
    for (const p of (a as { procs: object[] }).procs) expect(Object.keys(p).sort()).toEqual([...WATCH_PROC_KEYS].sort())
  }
  it('the before is the GO gate in the root, refused when missing or not the one whose facts were judged', () => {
    expect(() => macWatch(mac(null).m).watchStart({ gateSha256: sha })).toThrow(`no gate in the root (${MAC_GATE_IN_ROOT})`)
    expect(() => macWatch(mac(`${GATE_W}x`).m).watchStart({ gateSha256: sha })).toThrow(/not the one clouddev judged/)
  })
  it('answers pid, start, version, listening and changed per production process and the verdict; the person\'s sessions coming and going are no change, and every full line stays on the Mac', () => {
    const x = mac(GATE_W)
    const w = macWatch(x.m)
    const start = w.watchStart({ gateSha256: sha, task: 'b6fd2d93-10e7' })
    checkKeys(start)
    expect(start.kind).toBe('same')
    expect(start.procs.find((p) => p.pid === 101)).toEqual({ pid: 101, start: expect.any(Number), version: 'aaa111', listening: true, changed: false })
    noPlanted(sent(start))
    // A new session of the person's, with its prompt: logged on the Mac, the same production here.
    x.set(`${PROD}\n${WORK}\n${row(410, 1, `/Users/x/.local/share/claude/versions/2.1.0 --append-system-prompt "${PROMPT} 2" --resume ${UUID}`, 'Thu Dec  3 10:00:00 2026')}`)
    const same = w.watchSample()
    checkKeys(same)
    expect(same.kind).toBe('same')
    noPlanted(sent(same))
    // The production server replaced (a new pid on 3456, its command naming a task folder): an abort, the new pid named, nothing else.
    x.set(`${PROD.replace(/^ {2}110 .*$/m, row(111, 1, `/Applications/Walnut.app/Contents/MacOS/walnut-server --port 3456 --title "${TITLE}" --cwd ${TASK_PATH}`, 'Thu Dec  3 11:00:00 2026'))}\n${WORK}`)
    const changed = w.watchSample()
    checkKeys(changed)
    expect(changed.kind).toBe('abort')
    expect(changed.procs.filter((p) => p.changed).map((p) => p.pid)).toContain(111)
    noPlanted(sent(changed))
    noPlanted(watchLines(changed))
    // The full lines stay on the Mac, in the root (C0 copies them for the Mac's own judge).
    expect(x.kept['procs-changed.txt']).toContain(TASK_PATH)
    expect(x.kept['procs-during.txt']).toContain(TITLE)
  })
  it('answers pid and a fixed kind per new dialog or sound program; the program\'s text stays on the Mac', () => {
    const x = mac(GATE_W)
    const w = macWatch(x.m)
    w.watchStart({ gateSha256: sha })
    expect(w.dialogWatch()).toEqual([])
    x.set(`${PROD}\n${WORK}\n${row(420, 1, `/usr/bin/osascript -e display alert "${TITLE}" ${UUID}`, 'Thu Dec  3 12:00:00 2026')}\n${row(421, 1, `/usr/bin/afplay ${TASK_PATH}/${SHORT}.aiff`, 'Thu Dec  3 12:00:00 2026')}`)
    const fresh = w.dialogWatch()
    expect(fresh).toEqual([{ pid: 420, kind: 'dialog' }, { pid: 421, kind: 'sound' }])
    for (const d of fresh) expect(Object.keys(d).sort()).toEqual([...DIALOG_KEYS].sort())
    noPlanted(sent(fresh))
    expect(x.kept['dialogs.txt']).toContain(TITLE)
  })
  it('the fake Mac (no gate) takes its own snapshot as the before', () => {
    const x = mac(null)
    const a = macWatch(x.m).watchStart({})
    checkKeys(a)
    expect(a.kind).toBe('same')
    expect(x.kept['procs-before.txt']).toContain(PROMPT)
    noPlanted(sent(a))
  })
  it('a version is the plain name of a versions/<v>/ folder, never another part of a path', () => {
    expect(versionOf('/Users/x/.local/share/open-walnut/daemon/versions/aaa111/daemon')).toBe('aaa111')
    expect(versionOf(`${TASK_PATH}/bin/walnut`)).toBeNull()
    expect(versionOf(`/x/versions/${PROMPT}/daemon`)).toBeNull()
  })
})

describe('a dialed-in agent\'s other answers', () => {
  it('every operation is in exactly one class (a new one fails here until it is put in one)', () => {
    for (const op of Object.keys(OPS)) {
      const classes = [WRITES, DIAL_READS, DIAL_PIDS, DIAL_PLAIN].filter((c) => Object.hasOwn(c, op))
      expect(classes.length, `${op} is in ${classes.length} classes of agent-dial-policy.ts`).toBe(1)
    }
    expect(dialRefusal('somethingNew', [], '/private/tmp/wrb-ab12cd', () => true)).toMatch(/in no class/)
  })
  it('a read outside the root, and a pid outside the run, are refused; the run\'s own are answered', () => {
    const R = '/private/tmp/wrb-ab12cd'
    expect(dialRefusal('text', [`${TASK_PATH}/notes.md`], R, () => true)).toMatch(/reads outside the rehearsal root/)
    expect(dialRefusal('text', [`${R}/machine/home/x`], R, () => true)).toBeNull()
    expect(dialRefusal('processesIn', [[`${R}/machine`, TASK_PATH]], R, () => true)).toMatch(/processesIn argument 0/)
    expect(dialRefusal('side', [{ home: TASK_PATH, standbyDir: `${R}/s` }, { method: 'runningServer' }], R, () => true)).toMatch(/side home/)
    expect(dialRefusal('oldPathsLeft', [{ fromHome: '/home/u/a', toHome: `${R}/machine/home` }], R, () => true)).toBeNull()
    expect(dialRefusal('envOfPid', [400], R, (p) => p !== 400)).toMatch(/pid 400 is no process of the run/)
    expect(dialRefusal('procInfo', [500], R, (p) => p === 500)).toBeNull()
  })
  it('listenersUnder answers pid and address only (no command)', () => {
    const v = dialAnswer('listenersUnder', [{ pid: 7, addr: '127.0.0.1:41000', cmd: `claude --append-system-prompt "${PROMPT}" ${TASK_PATH}` }])
    expect(v).toEqual([{ pid: 7, addr: '127.0.0.1:41000' }])
  })
})

describe('the Mac evidence judge: the full report stays on the Mac, only status and id are printed', () => {
  it('prints one `<status>  <id>` line per check and RESULT, none of the planted text; judge.txt beside the files holds it', () => {
    const d = tmp()
    const after = gateText({ home: '/Users/x', ps: `${PROD}\n${PERSON}\n${row(430, 1, `/usr/bin/osascript -e display dialog "${TITLE} 2"`, 'Thu Dec  3 13:00:00 2026')}`, root: '/private/tmp/wrb-ab12cd' })
    const files: Record<string, string> = {
      'preflight.txt': GATE, 'post.txt': after,
      'cleanup.txt': `TERM 500 bun ${TASK_PATH}\nLEFT 501 ${PROMPT}\n[exit 1]\n`,
      'written-since.txt': `f 1796391300 ${TASK_PATH}/${TITLE}.md\nf 1796391300 /private/tmp/claude-501/x/${UUID}/out\n`,
      'sandbox-denials.txt': `run denials: 1\nrun processes: 3\nrun processes recorded: 2\nrun processes by cwd: 1\nunattributed run-shaped denials of production paths or ports: 1\nself test denials seen: 2\n--- unattributed run-shaped denials\nSandbox: bun(4) deny(1) file-read-data ${TASK_PATH}/${SHORT}\n`,
      'procs-changed.txt': `400 1796389200 - /Users/x/.local/share/claude/versions/2.1.0 turn claude --append-system-prompt "${PROMPT}"\n`,
    }
    for (const [n, v] of Object.entries(files)) fs.writeFileSync(path.join(d, n), v)
    const r = spawnSync(process.execPath, [path.join(MAC, 'judge-evidence.ts'), d, '--task', 'b6fd2d93-10e7', '--run-ports', '41000,41001'], { encoding: 'utf8' })
    expect(r.status).toBe(1)
    noPlanted(r.stdout)
    const lines = r.stdout.trim().split('\n')
    expect(lines.slice(0, -2).every((l) => /^(PASS|FAIL|VOID|NOTE) {2}[a-z0-9-]+$/.test(l)), r.stdout).toBe(true)
    expect(lines.at(-2)).toMatch(/^RESULT {2}FAIL \(\d+ checks, \d+ failed, \d+ void\)$/)
    expect(lines.at(-1)).toBe(`the whole report: ${path.basename(d)}/judge.txt on this Mac`)
    expect(r.stdout).toMatch(/^FAIL {2}cleanup-ended$/m)
    const report = fs.readFileSync(path.join(d, 'judge.txt'), 'utf8')
    expect(report).toContain(PROMPT)
    expect(fs.statSync(path.join(d, 'judge.txt')).mode & 0o777).toBe(0o600)
  })
  it('every check has a stable id of plain letters, the same for a check whatever its text', () => {
    const c = judgeMacEvidence({ 'preflight.txt': GATE, 'post.txt': GATE, 'cleanup.txt': '[exit 0]\nroot_gone\n', 'written-since.txt': '' })
    for (const x of c) expect(x.id).toMatch(/^[a-z0-9-]+$/)
    expect(new Set(c.map((x) => x.id)).size).toBe(c.length)
  })
})
