/**
 * The phone app asks for a big main thread stack. iOS gives 1 MB unless the binary asks for more, a
 * SwiftUI draw of a thread card filled it, and the app died with a bare signal 11 (build 406,
 * 2026-12-29). A simulator gives 8 MB to a build that asks for nothing, so no iOS test can see the
 * setting go: this one reads it. (ios-native/Walnut/Core/MainStack.swift)
 *
 * Only a Release build: a Debug build links the app as a library, where the linker refuses the flag.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'

const ROOT = path.resolve(import.meta.dirname, '../..')
const MB = 1024 * 1024

type Settings = Record<string, string>
type Target = { type: string; settings?: { base?: Settings; configs?: Record<string, Settings> } }

/** The stack a target's Release build asks the linker for, in bytes; 0 when it asks for none. */
function releaseStack(target: Target): number {
  const base = target.settings?.base ?? {}
  const release = target.settings?.configs?.Release ?? {}
  const all: Settings = { ...base, ...release }
  const flags = (all.OTHER_LDFLAGS ?? '').replace(/\$\((\w+)\)/g, (_, name: string) => all[name] ?? '')
  const asked = /-Wl,-stack_size,(0x[0-9a-f]+)/i.exec(flags)
  return asked ? Number(asked[1]) : 0
}

describe('the phone app main thread stack', () => {
  const project = parse(fs.readFileSync(path.join(ROOT, 'ios-native/project.yml'), 'utf8')) as { targets: Record<string, Target> }
  const apps = Object.entries(project.targets).filter(([, t]) => t.type === 'application')

  it('is at least 8 MB in every app the project builds, in whole 16 KB pages', () => {
    expect(apps.length).toBeGreaterThan(0)
    for (const [name, target] of apps) {
      expect(releaseStack(target), `${name}: MAIN_STACK is in OTHER_LDFLAGS of its Release build`).toBeGreaterThanOrEqual(8 * MB)
      expect(releaseStack(target) % (16 * 1024), `${name}: the linker takes whole pages only`).toBe(0)
    }
  })

  it('sees the flag go', () => {
    const base = { OTHER_LDFLAGS: '$(inherited) $(MAIN_STACK)', MAIN_STACK: '' }
    expect(releaseStack({ type: 'application', settings: { base } })).toBe(0)
    expect(releaseStack({ type: 'application', settings: { base: { OTHER_LDFLAGS: '-lresolv' }, configs: { Release: { MAIN_STACK: '-Wl,-stack_size,0x800000' } } } })).toBe(0)
    expect(releaseStack({ type: 'application', settings: { base, configs: { Release: { MAIN_STACK: '-Wl,-stack_size,0x800000' } } } })).toBe(8 * MB)
  })
})
