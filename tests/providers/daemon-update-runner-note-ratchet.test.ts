/**
 * Every way a daemon update try learns that an update runner is at work on the host notes it
 * (noteUpdateRunnerAtWork, daemon-update-claim.ts), so a link lost while that runner swaps the
 * daemon is judged when it is back instead of counted as a fault (link-lost-metric.ts).
 *
 * 2026-12-05 05:12Z: clouddev's and newdev's tries had both just been told "still running on the
 * host" (neither held a claim) when that runner switched builds; each link's loss was counted.
 * A new postponement for a runner at work, or a new catch of the held error, fails here until it
 * notes the runner too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.join(__dirname, '../../src')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(p))
    else if (e.name.endsWith('.ts')) out.push(p)
  }
  return out
}

interface Site { file: string; line: number; text: string }

function sites(match: (line: string) => boolean): Array<Site & { near: string }> {
  const found: Array<Site & { near: string }> = []
  for (const file of sourceFiles(SRC)) {
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    lines.forEach((text, i) => {
      if (!match(text)) return
      found.push({ file: path.relative(SRC, file), line: i + 1, text: text.trim(), near: lines.slice(Math.max(0, i - 2), i + 8).join('\n') })
    })
  }
  return found
}

describe('a try that meets an update runner at work on the host notes it', () => {
  it('every postponement that says an update is still running on the host notes the runner', () => {
    const found = sites((l) => /still running on the host/.test(l) && !/^\s*(\/\/|\*)/.test(l))
    // Each place that says so, named: a new one fails here until it is judged and listed.
    expect(found.map((s) => s.file).sort()).toEqual([
      'providers/daemon-connection.ts',          // readBackUnreadUpdate() === 'running'
      'providers/daemon-net-update-io.ts',       // the launcher said RUNNER_BUSY (raised, checked below)
      'providers/daemon-net-update.ts',          // launched.unread
      'providers/daemon-update-behind.ts',       // the bound table's wording, no postponement
    ])
    const postponing = found.filter((s) => /postpone(Upgrade)?\(/.test(s.text))
    expect(postponing).toHaveLength(2)
    const missing = postponing.filter((s) => !s.near.includes('noteUpdateRunnerAtWork('))
    expect(missing.map((s) => `${s.file}:${s.line} ${s.text}`)).toEqual([])
  })

  it('every held error raised for a runner or its probation says so, and every catch of it reads it', () => {
    const raised = sites((l) => /new NetUpdateHeldError\(/.test(l) && /(RUNNER_BUSY|PROBATION_BUSY|still running on the host)/.test(l))
    expect(raised.length).toBeGreaterThanOrEqual(2)
    expect(raised.filter((s) => !s.text.includes('runnerAtWork: true')).map((s) => `${s.file}:${s.line} ${s.text}`)).toEqual([])
    const caught = sites((l) => /instanceof NetUpdateHeldError|name === 'NetUpdateHeldError'/.test(l) && !/^\s*(\/\/|\*)/.test(l))
    const readers = caught.filter((s) => /^\s*if \(/.test(s.text))
    expect(readers.length).toBeGreaterThanOrEqual(2)
    // Every catch, named. The remote paths postpone and note the runner; the Mac's own local daemon
    // (local-daemon-service.ts) answers 'busy' and has no host link to judge.
    expect(readers.map((s) => s.file).sort()).toEqual([
      'providers/daemon-connection.ts',
      'providers/daemon-net-update.ts',
      'providers/local-daemon-service.ts',
    ])
    const deciding = readers.filter((s) => s.file !== 'providers/local-daemon-service.ts')
    expect(deciding.filter((s) => !s.near.includes('noteUpdateRunnerAtWork(')).map((s) => `${s.file}:${s.line} ${s.text}`)).toEqual([])
  })
})
