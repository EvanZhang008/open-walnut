/**
 * Guard: every start of a session the phone makes names its press (ios-native/Walnut/Stores/StartPresses.swift), so a
 * start pressed again after a lost answer is the same start on the server. One function sends them all, and one place
 * makes their ids; a start added later that posts on its own would start twice again.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const APP = path.resolve(import.meta.dirname, '../../ios-native/Walnut')

function swift(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? swift(p) : e.name.endsWith('.swift') ? [p] : []
  })
}
/** The code without its comment lines. */
const code = (text: string): string => text.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
/** A POST of a start, in any spelling of the call: `/sessions` itself, or a path that ends in `/start`. */
const OWN_POST = /\b(?:send|sendAbsolute)\(\s*"POST",\s*"(?:\/api\/v1)?(?:\/sessions|\/tasks\/[^\n"]*\/start)"/g

describe('a start the phone makes names its press', () => {
  const files = swift(APP).map((file) => ({ file: path.relative(APP, file), text: code(fs.readFileSync(file, 'utf8')) }))

  it('the guard sees a start that posts on its own', () => {
    expect('try await send(\n  "POST", "/sessions",\n'.match(OWN_POST)).toHaveLength(1)
    expect('send("POST", "/tasks/\\(escape(id))/start", body: b)'.match(OWN_POST)).toHaveLength(1)
    expect('send("POST", "/sessions/\\(id)/fork", body: b)'.match(OWN_POST)).toBeNull()
  })

  it('no start goes out but through sendStart', () => {
    expect(files.filter((f) => f.text.match(OWN_POST)).map((f) => f.file), 'send it with sendStart (StartPresses.swift)').toEqual([])
    const starts = files.flatMap((f) => [...f.text.matchAll(/\bsendStart\(\s*"/g)].map(() => f.file))
    expect(starts.length).toBeGreaterThanOrEqual(7)
  })

  it('the id of a start is made in one place, and sendStart puts it on the request', () => {
    expect(files.filter((f) => /\bStartPresses\.(?:press|over)\(/.test(f.text)).map((f) => f.file)).toEqual(['Stores/StartPresses.swift'])
    const api = files.find((f) => f.file === 'API/WalnutAPI.swift')!.text
    expect(api).toContain('if let opId { request.setValue(opId, forHTTPHeaderField: "x-walnut-op-id") }')
  })
})
