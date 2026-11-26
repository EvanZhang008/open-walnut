/**
 * The top-level source folders of the phone app and of each of its extensions, read from
 * ios-native/project.yml: every target that is not a test bundle. The iOS source scans
 * (no HTTP cache, test-run marks, the UI standard) walk these, so a new extension is scanned
 * the day its target lands, never only once someone remembers to add its folder (2026-11-25:
 * the Share extension's folder was in none of the three hand-written lists).
 */
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'

export const IOS_ROOT = path.resolve(import.meta.dirname, '../../ios-native')

interface Target { type?: string; sources?: Array<string | { path?: string }> }

export function iosTargetDirs(yml = fs.readFileSync(path.join(IOS_ROOT, 'project.yml'), 'utf8')): string[] {
  const targets = (parse(yml) as { targets?: Record<string, Target> }).targets ?? {}
  const dirs = new Set<string>()
  for (const target of Object.values(targets)) {
    if (!target.type || target.type.startsWith('bundle.')) continue
    for (const source of target.sources ?? []) {
      const p = typeof source === 'string' ? source : source.path
      if (p) dirs.add(p.split('/')[0])
    }
  }
  return [...dirs].sort()
}
