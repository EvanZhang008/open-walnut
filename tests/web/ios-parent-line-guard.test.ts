/**
 * The phone's parent line says what the web's says and taps where the web's clicks go (2026-12-08,
 * the user asked for the word Parent and for the title to always be clickable). The rule is ported to
 * Swift (ios-native/Walnut/Views/Org/OrgThreadLayers.swift `target`, `parentLines`), so the words and
 * the shape of the rule are compared here, read from the sources, where a land runs it.
 *
 * Fails when:
 *  - the phone's word before the title or its "nowhere to go" words drift from thread-card-words.ts;
 *  - the server's parentTarget or the phone's `target` stop going held parent first, then round the
 *    siblings, then nowhere;
 *  - the phone draws the old "Part of" words again.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { NO_OTHER_UNDER_PARENT, PARENT_LABEL } from '../../src/core/org/thread-card-words.js'

const root = path.resolve(import.meta.dirname, '../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
const LAYERS = read('ios-native/Walnut/Views/Org/OrgThreadLayers.swift')
const VIEW = read('ios-native/Walnut/Views/Org/OrgThreadsView.swift')

describe('the phone draws the parent line as the web does', () => {
  it('the same words', () => {
    expect(/static let parentLabel = "([^"]+)"/.exec(LAYERS)?.[1]).toBe(PARENT_LABEL)
    expect(/static let noOtherUnderParent = "([^"]+)"/.exec(LAYERS)?.[1]).toBe(NO_OTHER_UNDER_PARENT)
    expect(VIEW).toContain('Text("\\(OrgThreadLayers.parentLabel): ")')
    expect(VIEW).not.toMatch(/"Part of /)
  })

  it('the same taps: the held parent, else round the other cards under it, else nowhere', () => {
    const server = read('src/core/org/thread-layers-view.ts')
    expect(server).toContain("if (line.held) return { to: line.id, goes: 'parent' };")
    expect(server).toContain('if (!line.siblings.length) return { to: undefined, why: NO_OTHER_UNDER_PARENT };')
    expect(server).toContain('to: line.siblings[click % line.siblings.length]!')
    expect(server).toContain("held: !p.named && cards.has(p.id), siblings: (under.get(p.id) ?? []).filter((id) => id !== t.id)")
    expect(LAYERS).toContain('if p.held { return p.id }')
    expect(LAYERS).toContain('guard !p.siblings.isEmpty else { return nil }')
    expect(LAYERS).toContain('p.held = !p.named && cards.contains(p.id)')
    expect(LAYERS).toContain('p.siblings = (under[p.id] ?? []).filter { $0 != t.id }')
  })
})
