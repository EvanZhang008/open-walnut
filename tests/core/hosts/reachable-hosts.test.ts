/**
 * A background pass never takes a host to reach straight from session records: a record outlives its
 * host. 2026-12-24: two hosts removed in Settings, still named by old sessions, made the terminal
 * orphan sweep and the usage pass fail with "Unknown host" on every run.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { reachableHosts } from '../../../src/core/hosts/link.js'
import { DOOR_TRANSPORT } from '../../../src/core/hosts/host-transports.js'
import { OWN_ROW_ON, asMachine } from '../../helpers/own-row-machine.js'

describe('reachableHosts', () => {
  it('keeps this machine and the rows that are on, once each; drops removed, off and waiting hosts', async () => {
    const hosts = {
      on: { hostname: 'on.invalid' },
      off: { hostname: 'off.invalid', enabled: false },
      waiting: { hostname: 'waiting.invalid', discovered: true, connect: 'ask' },
    }
    const names = ['__local__', 'on', 'on', 'off', 'waiting', 'removed', 'constructor']
    expect(await reachableHosts(names, { hosts } as never)).toEqual(['__local__', 'on'])
    expect(await reachableHosts(['removed', '__local__'], {} as never)).toEqual(['__local__'])
  })

  it('answers as the link does: this machine\'s own row even when off, never a row reached only through its door', async () => {
    const hosts = { 'cloud-box': { hostname: 'cloud-box.invalid', enabled: false }, door: { hostname: 'door.invalid', transport: DOOR_TRANSPORT } }
    const config = { hosts, ...OWN_ROW_ON } as never
    expect(await asMachine('machine-b', () => reachableHosts(['cloud-box', 'door'], config))).toEqual(['cloud-box'])
    expect(await asMachine('machine-a', () => reachableHosts(['cloud-box', 'door'], config))).toEqual([])
  })
})

describe('host names collected from session records', () => {
  const root = path.resolve(import.meta.dirname, '../../..')
  /** Collects names and reaches none of them. */
  const REACHES_NONE: Record<string, string> = {
    'src/core/hosts/found-hosts-store.ts': 'marks which found hosts have work on them; dials nothing',
  }
  const READS_SESSIONS = /\b(sessionStoreView|listSessions|sessionRowsWhere)\(/
  const COLLECTS_HOSTS = /\.add\(\w+\.host\b|\.map\(\(?\w+\)?\s*=>\s*\w+\.host\b/g

  const count = (text: string, re: RegExp) => text.match(re)?.length ?? 0

  function offenders(files: Array<[string, string]>): string[] {
    // One filter per list collected: a file that filters one list does not cover a second one.
    return files.filter(([file, text]) => READS_SESSIONS.test(text) && !REACHES_NONE[file]
      && count(text, COLLECTS_HOSTS) > count(text, /\breachableHosts\(/g)).map(([file]) => file)
  }

  it('go through reachableHosts before a pass reaches them', () => {
    const files = (fs.readdirSync(path.join(root, 'src'), { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts')).map((f): [string, string] => [`src/${f.split(path.sep).join('/')}`, fs.readFileSync(path.join(root, 'src', f), 'utf8')])
    expect(offenders(files), 'filter the names with reachableHosts (src/core/hosts/link.ts), or list the file with why it reaches none').toEqual([])
    for (const file of Object.keys(REACHES_NONE)) {
      const text = files.find(([f]) => f === file)?.[1] ?? ''
      expect(READS_SESSIONS.test(text) && count(text, COLLECTS_HOSTS) > 0, `${file} no longer collects hosts: drop it from the list`).toBe(true)
    }
  })

  it('sees a new pass that skips it', () => {
    const text = 'for (const s of await sessionStoreView()) if (s.host) hosts.add(s.host)'
    expect(offenders([['src/new.ts', text]])).toEqual(['src/new.ts'])
    expect(offenders([['src/new.ts', `${text}\nawait reachableHosts(hosts, config)`]])).toEqual([])
    expect(offenders([['src/new.ts', `${text}\n${text}\nawait reachableHosts(hosts, config)`]])).toEqual(['src/new.ts'])
  })
})
