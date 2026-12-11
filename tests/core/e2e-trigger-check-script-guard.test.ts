/**
 * A trigger an e2e test arms on a real test server runs a check that is there.
 *
 * The bug (2026-12-11, tests/e2e/trigger-park.test.ts "a background agent coming back inside that turn
 * leaves it Waiting", 2 of 4 runs alone): its triggers named `bash ~/.open-walnut/triggers/pr-123/check.sh`,
 * which no step wrote. The test stood in for the daemon pool (setTriggerDaemonLookupForTest), but the
 * server still armed its own in-process Walnut server with the set, and that runs every armed check
 * for real, 5 s after it is armed: each failed (exit 127), and the failure was told to the trigger's
 * task as a message of its own. Landing in the turn the case held open, it kept that session running
 * past the case's wait for the turn's end. Now a stand-in arms no real daemon
 * (src/core/routines/trigger-daemon.ts triggerDaemonStandIn; tests/providers/daemon-connection-triggers-probe.test.ts).
 *
 * The scan, over tests/e2e/ (its Playwright specs in browser/ excluded), for the files whose triggers
 * a real daemon does run: a file that starts a server (startServer), stands in for no daemon, and
 * names a script in a trigger's check (`run: 'bash <dir>/<name>.sh'`, `sh <name>.sh`, a template too)
 * also writes a file of that name (writeFile or writeFileSync, the name quoted on its own), as
 * tests/e2e/task-wait-resume.test.ts does, or the script is listed in KEPT with why no check of it
 * runs. An entry that matches nothing fails.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

interface Kept { file: string; script: string; why: string }

const KEPT: Kept[] = [
  {
    file: 'tests/e2e/offline-trigger-create-server-e2e.test.ts',
    script: 'other.sh',
    why: 'a second trigger under an id the host already gave, refused (409): it is never armed',
  },
]

/** The string literals a `run:` key takes in one file's text (comments dropped first). */
function runLiterals(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/\brun\s*:\s*(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) out.push(m[2]!)
  return out
}

/** The scripts a check runs with sh or bash, by the name of the file (its last path part). */
export function checkScripts(text: string): string[] {
  const names = new Set<string>()
  for (const run of runLiterals(text)) {
    for (const m of run.matchAll(/(?:^|[\s;&|(])(?:ba)?sh\s+([^\s;&|)'"`]+\.sh)\b/g)) names.add(m[1]!.split('/').pop()!)
  }
  return [...names]
}

/** The scripts of a file's triggers that it never writes. */
export function unwrittenScripts(source: string): string[] {
  const text = source
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/.*$/gm, '')
  if (!/\bstartServer\s*\(/.test(text)) return []
  // A file that stands in for the daemon pool arms no real daemon: no check of it runs.
  if (/\bsetTriggerDaemonLookupForTest\s*\(/.test(text)) return []
  const writes = /\bwriteFile(?:Sync)?\s*\(/.test(text)
  return checkScripts(text).filter((name) => {
    if (!writes) return true
    // The name quoted on its own (a path part handed to the write), not only inside a run string.
    const quoted = new RegExp(`(['"\`])(?:[^'"\`\\n]*/)?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1`)
    return !quoted.test(text)
  })
}

function e2eFiles(repo: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const rel = path.relative(repo, full).split(path.sep).join('/')
      if (entry.isDirectory()) { if (rel !== 'tests/e2e/browser') walk(full); continue }
      if (/\.(?:ts|mts|js|mjs)$/.test(entry.name)) out.push(rel)
    }
  }
  walk(path.join(repo, 'tests/e2e'))
  return out.sort()
}

describe('e2e triggers a real daemon runs have a check that is there', () => {
  it('finds a script no step writes, and leaves one the file writes alone', () => {
    const server = "server = await startServer({ port: 0, dev: true })\n"
    const missing = `${server}const body = { run: 'bash ~/.open-walnut/triggers/pr-123/check.sh', every: '5m' }`
    expect(unwrittenScripts(missing)).toEqual(['check.sh'])
    const template = `${server}const check = { run: \`bash ~/.open-walnut/triggers/\${name}/check.sh\` }`
    expect(unwrittenScripts(template)).toEqual(['check.sh'])
    expect(unwrittenScripts(`${server}const check = { run: 'sh watch.sh', host: 'devbox' }`)).toEqual(['watch.sh'])
    // Written by the file: a path part quoted on its own, handed to writeFile.
    const written = `${server}await fs.writeFile(path.join(dir, 'check.sh'), 'echo')\nconst body = { run: \`bash ~/.open-walnut/triggers/\${name}/check.sh\` }`
    expect(unwrittenScripts(written)).toEqual([])
    // A write of some other file does not cover it.
    expect(unwrittenScripts(`${server}await fs.writeFile(path.join(dir, 'other.sh'), 'echo')\nconst c = { run: 'bash check.sh' }`)).toEqual(['check.sh'])
    // A stand-in for the daemon pool: no real daemon runs its checks.
    expect(unwrittenScripts(`${server}setTriggerDaemonLookupForTest(() => fakeDaemon())\nconst c = { run: 'bash check.sh' }`)).toEqual([])
    // No server, no real check: a unit test's trigger fixture is not scanned.
    expect(unwrittenScripts("const body = { run: 'bash check.sh' }")).toEqual([])
    // A run that is no script, and a comment quoting one.
    expect(unwrittenScripts(`${server}const c = { run: 'echo \\'{"fire": false}\\'' }\n// run: 'bash old.sh' was the old way`)).toEqual([])
  })

  it('no e2e file arms a trigger whose check script it never writes, outside the kept ones', () => {
    const repo = path.resolve(__dirname, '../..')
    const found: string[] = []
    const seen = new Set<Kept>()
    for (const file of e2eFiles(repo)) {
      for (const script of unwrittenScripts(fs.readFileSync(path.join(repo, file), 'utf8'))) {
        const kept = KEPT.find((k) => k.file === file && k.script === script)
        if (kept) seen.add(kept)
        else found.push(`${file}: ${script}`)
      }
    }
    expect(found, 'write the check (a quiet one: `cat >/dev/null; echo \'{"fire": false}\'`) before the trigger is armed, as tests/e2e/task-wait-resume.test.ts does, or list it here with why no check of it runs').toEqual([])
    expect(KEPT.filter((k) => !seen.has(k)).map((k) => `${k.file}: ${k.script}`), 'stale KEPT entries: remove them').toEqual([])
  })
})
