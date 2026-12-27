/**
 * An option a command does not have is refused with the closest one it has, by every command
 * (2026-12-27: `walnut add "x" -c Work` saved the task and dropped `-c Work` without a word).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DATA_COMMANDS, parseCommandArgs, usageLine } from '../../src/lib/command-flags.js'
import { unknownOption } from '../../src/ops/arg-hints.js'
import { quotedStrings } from '../helpers/source-literals.js'

const ROOT = path.resolve(import.meta.dirname, '../..')

describe('parseCommandArgs', () => {
  it('reads long, short and = forms, and words after --', () => {
    const r = parseCommandArgs(['Fix it', '--project=marina', '-p', 'important', '--due', '2026-08-20'], DATA_COMMANDS.add)
    expect(r.ok && [r.args, r.value('--project'), r.value('--priority'), r.value('--due'), r.value('--list')])
      .toEqual([['Fix it'], 'marina', 'important', '2026-08-20', undefined])
    for (const p of ['-pimportant', '-p=important', '--priority=important']) {
      const joined = parseCommandArgs(['x', p], DATA_COMMANDS.add)
      expect(joined.ok && joined.value('--priority'), p).toBe('important')
    }
    const dashed = parseCommandArgs(['--', '-5 degrees outside'], DATA_COMMANDS.add)
    expect(dashed.ok && dashed.args).toEqual(['-5 degrees outside'])
  })

  it('refuses an unknown option and names the closest', () => {
    const say = (argv: string[], spec: Parameters<typeof parseCommandArgs>[1]) => {
      const r = parseCommandArgs(argv, spec)
      return r.ok ? 'accepted' : r.message
    }
    expect(say(['x', '-c', 'Work'], DATA_COMMANDS.add)).toBe("unknown option -c (did you mean --project?)")
    expect(say(['x', '--projct=Work'], DATA_COMMANDS.add)).toBe("unknown option --projct (did you mean --project?)")
    expect(say(['--stauts', 'todo'], DATA_COMMANDS.tasks)).toBe("unknown option --stauts (did you mean --status?)")
    expect(say(['--verbose'], DATA_COMMANDS.projects)).toBe("unknown option --verbose")
    expect(say(['Fix', 'the', 'bug'], DATA_COMMANDS.add)).toBe('too many arguments: the bug (one <title> at a time; quote one of several words)')
    expect(say(['todo'], DATA_COMMANDS.tasks)).toBe('too many arguments: todo')
    expect(say(['x', '--due'], DATA_COMMANDS.add)).toBe("option '--due' needs a value: --due <YYYY-MM-DD>")
    expect(unknownOption('-x', ['-p', '-l', '--project'])).toBe('unknown option -x')
    expect(unknownOption('--tba', 'usage: walnut browser <command> [--tab N] [--json]')).toBe('unknown option --tba (did you mean --tab?)')
  })

  it('the usage line lists every option', () => {
    expect(usageLine('tasks', DATA_COMMANDS.tasks)).toBe('usage: walnut tasks [-s, --status <status>] [--project <name>] [--json]')
  })
})

describe('every data command reads its options in one place', () => {
  const fast = fs.readFileSync(path.join(ROOT, 'src/cli-fast.ts'), 'utf8')

  it('each command the slim entry serves goes through parse(), or has a parser that refuses', () => {
    const served = quotedStrings(fast.match(/LITE_COMMANDS = new Set\(\[([\s\S]*?)\]\)/)![1])
    const own = new Set(['tools', 'peers', 'trigger-check'])
    for (const name of served.filter((n) => !own.has(n))) expect(fast, name).toContain(`parse('${name}')`)
    expect(served.filter((n) => !own.has(n)).sort()).toEqual(Object.keys(DATA_COMMANDS).sort())
  })

  it('declares what commander declares for the full CLI', () => {
    const index = fs.readFileSync(path.join(ROOT, 'src/commands/index.ts'), 'utf8')
    for (const [name, spec] of Object.entries(DATA_COMMANDS)) {
      const from = index.search(new RegExp(`\\.command\\('${name}( <[^']*)?'\\)`))
      if (from < 0) continue // guide has no commander twin
      const block = index.slice(from, index.indexOf('.action(', from))
      const declared = [...block.matchAll(/\.option\('(?:-\w, )?(--[\w-]+)/g)].map((m) => m[1]).sort()
      expect(('options' in spec ? spec.options.map((o) => o.long) : []).slice().sort(), name).toEqual(declared)
    }
  })
})

describe('the commands themselves', () => {
  const run = (entry: string, ...argv: string[]) => {
    const home = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'walnut-cli-flags-'))
    try {
      const r = spawnSync('bun', [path.join(ROOT, entry), ...argv], {
        encoding: 'utf8', timeout: 60_000,
        // No server answers here: an option refused late would read as "not running".
        env: { ...process.env, HOME: home, WALNUT_HOME: path.join(home, '.open-walnut'), OPEN_WALNUT_API_URL: 'http://127.0.0.1:9', WALNUT_AGENT_SOCKET: '', WALNUT_SESSION_ID: '' },
      })
      return { code: r.status, out: r.stdout, err: r.stderr }
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  }

  it('add -c is refused before any request', () => {
    const r = run('src/cli-fast.ts', 'add', 'x', '-c', 'Work')
    expect(r.code).toBe(1)
    expect(r.err).toContain("error: unknown option -c (did you mean --project?)")
    expect(r.err).toContain('usage: walnut add <title>')
    const before = run('src/cli-fast.ts', '--dry-run', 'add', 'x')
    expect([before.code, before.err.trim()]).toEqual([1, 'error: unknown option --dry-run'])
  }, 60_000)

  it('lists without Microsoft To-Do says so in one line, and logs --json prints only JSON', () => {
    const lists = run('src/cli.ts', 'lists')
    expect(lists.code).toBe(1)
    expect(lists.err).toContain('error: Microsoft To-Do has no client_id yet.')
    expect(lists.err).not.toMatch(/MsTodoAuthError|\n\s+at /)
    const logs = run('src/cli.ts', 'logs', '--json', '-n', '3')
    for (const line of logs.out.trim().split('\n').filter(Boolean)) expect(() => JSON.parse(line), line).not.toThrow()
  }, 120_000)
})
