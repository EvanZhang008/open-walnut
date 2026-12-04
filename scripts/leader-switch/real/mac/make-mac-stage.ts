/**
 * D1: make what the Mac pulls, on clouddev (in the dev container, from a worktree at the landed commit):
 *
 *   bun scripts/leader-switch/real/mac/make-mac-stage.ts <stage dir in $SD> --gate <preflight.txt> --cd <ssh alias> \
 *     --evidence <dir outside any repo> [--ports 32768-60999] [--no-node-modules]
 *
 * Writes code.tgz (git archive of the commit), dist.tgz (the web build and the darwin daemon, no Linux daemons), nm.tgz,
 * bun (the pinned darwin runtime from clouddev's cross-compile cache), run.tgz (plan.json, rehearsal.sb, token 0600,
 * bun.version, decoy-port), manifest.txt, plan.json, token and sheet.md. Prints the sheet.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { parseGate } from '../../mac-judge.js'
import { evidenceInRepo } from '../../mac-evidence.js'
import { buildPlan, manifestText, profileFor, renderSheet, type StageInput } from './stage.js'
import { freePort } from '../../../lib/free-port.mjs'

const REPO = path.resolve(import.meta.dirname, '../../../..')
const args = process.argv.slice(2)
const flag = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined }
const stg = path.resolve(args.find((a) => !a.startsWith('--') && a !== flag('--gate') && a !== flag('--cd') && a !== flag('--evidence') && a !== flag('--ports')) ?? '')
if (!flag('--gate') || !flag('--cd') || !flag('--evidence') || !fs.existsSync(path.dirname(stg))) { console.error('usage: make-mac-stage.ts <stage dir> --gate <file> --cd <alias> --evidence <dir> [--ports lo-hi] [--no-node-modules]'); process.exit(2) }
const inRepo = evidenceInRepo(path.resolve(flag('--evidence')!))
if (inRepo) { console.error(`--evidence is ${inRepo}: never`); process.exit(2) }
const git = (a: string[]) => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8' }).trim()
if (git(['status', '--porcelain', '--untracked-files=no'])) { console.error('the tree has changes: the Mac runs a landed commit only'); process.exit(2) }
const commit = git(['rev-parse', 'HEAD'])
try { execFileSync('git', ['-C', REPO, 'merge-base', '--is-ancestor', commit, 'refs/trunk/main']) } catch { console.error(`the commit ${commit} is not on trunk`); process.exit(2) }
const gate = parseGate(fs.readFileSync(flag('--gate')!, 'utf8'))
if (!gate.home.startsWith('/')) { console.error('the gate has no home: run gate.sh first'); process.exit(2) }
const run = randomBytes(3).toString('hex')
const [lo, hi] = (flag('--ports') ?? '32768-60999').split('-').map(Number) as [number, number]
const bunVersion = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).packageManager.replace(/^bun@/, '') as string
// The control port is the Mac's loopback port too: made up here below the tunnel range (20000 to 29999), free on this computer, never the production's.
const control = await (async () => { for (let i = 0; i < 50; i++) { const p = 20000 + Math.floor(Math.random() * 10000); if (await new Promise<boolean>((r) => { const s = net.createServer(); s.once('error', () => r(false)); s.listen(p, '127.0.0.1', () => s.close(() => r(true))) })) return p } throw new Error('no free control port') })()
const input: StageInput = { run, root: `/private/tmp/wrb-${run}`, sd: path.dirname(stg), cd: flag('--cd')!, home: gate.home, commit, control, range: [lo, hi], decoyPort: await freePort(), bunVersion, evidence: path.resolve(flag('--evidence')!) }
const plan = buildPlan(input)
fs.mkdirSync(stg, { recursive: true, mode: 0o700 })
fs.mkdirSync(path.join(input.evidence), { recursive: true })

const tgz = (name: string, cmd: string, a: string[], cwd = REPO) => new Promise<void>((resolve, reject) => {
  const out = fs.createWriteStream(path.join(stg, name), { mode: 0o600 })
  const p = spawn(cmd, a, { cwd, stdio: ['ignore', 'pipe', 'inherit'] })
  const z = spawn('gzip', ['-1'], { stdio: ['pipe', 'pipe', 'inherit'] })
  p.stdout.pipe(z.stdin); z.stdout.pipe(out)
  // Done only when the archiver exited 0 AND the file is written: a failed tar must not leave a partial archive with a valid hash.
  let archived = false
  let written = false
  const done = () => { if (archived && written) resolve() }
  out.on('finish', () => { written = true; done() })
  p.on('error', reject); z.on('error', reject)
  p.on('close', (c) => { if (c !== 0) reject(new Error(`${cmd} ${a[0]} exited ${c}`)); else { archived = true; done() } })
})
await tgz('code.tgz', 'git', ['archive', '--format=tar', commit])
await tgz('dist.tgz', 'tar', ['-c', '-C', REPO, '--exclude=*.map', '--exclude=dist/daemon-binaries/daemon-linux-*', '--exclude=dist/daemon-binaries/dtach-linux-*', 'dist'])
if (args.includes('--no-node-modules')) await tgz('nm.tgz', 'tar', ['-c', '-C', REPO, '--files-from=/dev/null'])
else await tgz('nm.tgz', 'tar', ['-c', '-C', REPO, '--exclude=node_modules/.cache', '--exclude=node_modules/onnxruntime-node', '--exclude=node_modules/onnxruntime-web', '--exclude=node_modules/@huggingface', '--exclude=node_modules/playwright-core/.local-browsers', 'node_modules'])
const cache = path.join(os.homedir(), '.bun', 'install', 'cache', `bun-darwin-aarch64-v${bunVersion}`)
if (!fs.existsSync(cache)) { console.error(`no ${cache}: bun build --compile --target=bun-darwin-arm64 downloads it (scripts/build-daemon.sh does)`); process.exit(2) }
fs.copyFileSync(cache, path.join(stg, 'bun'))
// The run folder: staged on the Mac into <root>/run, the token 0600.
const runDir = path.join(stg, 'run')
fs.rmSync(runDir, { recursive: true, force: true })
fs.mkdirSync(runDir, { mode: 0o700 })
const token = randomBytes(32).toString('hex')
fs.writeFileSync(path.join(runDir, 'token'), `${token}\n`, { mode: 0o600 })
fs.writeFileSync(path.join(runDir, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`)
fs.writeFileSync(path.join(runDir, 'rehearsal.sb'), profileFor(input))
fs.writeFileSync(path.join(runDir, 'bun.version'), `${bunVersion}\n`)
fs.writeFileSync(path.join(runDir, 'decoy-port'), `${input.decoyPort}\n`)
await new Promise<void>((resolve, reject) => { const p = spawn('tar', ['-czf', path.join(stg, 'run.tgz'), '-C', runDir, '.'], { stdio: 'inherit' }); p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`tar run exited ${c}`)))) })
fs.copyFileSync(path.join(runDir, 'plan.json'), path.join(stg, 'plan.json'))
fs.copyFileSync(path.join(runDir, 'token'), path.join(stg, 'token'))
const names = ['code.tgz', 'dist.tgz', 'nm.tgz', 'run.tgz', 'bun']
fs.writeFileSync(path.join(stg, 'manifest.txt'), manifestText(names.map((name) => ({ name, sha256: createHash('sha256').update(fs.readFileSync(path.join(stg, name))).digest('hex') }))))
const sheet = renderSheet(input, plan, [...names, 'manifest.txt'])
fs.writeFileSync(path.join(stg, 'sheet.md'), sheet)
console.log(sheet)
