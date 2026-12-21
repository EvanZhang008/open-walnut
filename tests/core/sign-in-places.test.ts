/**
 * One machine's sign-in is asked of the user once, whatever the outlet (src/core/sign-in-places.ts;
 * 2026-11-30: a letter, a task's card and another task's card asked one dev box's sign-in with three
 * commands, because only letters were told apart by machine). The pure match, and a guard that every
 * outlet and every place goes through it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { findSignInPlace, sameSignInMachine, signInPlaceMessage, type SignInPlace } from '../../src/core/sign-in-places.js'
import { isSignInAsk } from '../../src/core/sign-in-ask.js'
import { thisMachine } from '../../src/core/own-machine.js'

const src = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../src', f), 'utf8')

const PLACES: SignInPlace[] = [
  { kind: 'thread', host: 'devbox', taskId: 'node-a', node: 'node-a', title: 'Push waits on devbox', words: 'Run acmelogin -s on devbox', threadId: 'th-1', at: '2026-11-30T18:24:00Z' },
  { kind: 'letter', host: 'devbox', taskId: 'task-b', title: 'Log review', words: 'please run acmelogin -o', letterId: 'lt-2', at: '2026-11-30T19:25:00Z' },
  { kind: 'letter', host: '__local__', title: 'Mac certificate', words: 'Please run acmelogin on the Mac', letterId: 'lt-mac', at: '2026-11-30T11:17:00Z' },
  { kind: 'status', host: null, taskId: 'task-c', title: 'Report', words: 'Sign in again so the tests run', at: '2026-11-30T20:00:00Z' },
]

describe('a sign-in ask meets the places by machine', () => {
  it('one machine: the same, or one names none', () => {
    expect(sameSignInMachine('devbox', 'devbox')).toBe(true)
    expect(sameSignInMachine('devbox', null)).toBe(true)
    expect(sameSignInMachine(null, '__local__')).toBe(true)
    expect(sameSignInMachine('devbox', '__local__')).toBe(false)
  })

  it('the oldest place of that machine, never the Mac\'s for another machine, never the writer\'s own', () => {
    expect(findSignInPlace('devbox', PLACES, { taskId: 'task-x', outlet: 'thread' })?.threadId).toBe('th-1')
    // The Mac's certificate letter is older, but it is the Mac's: the dev box ask never points at it.
    expect(findSignInPlace('devbox', PLACES, { taskId: 'task-x', outlet: 'report' })?.letterId).not.toBe('lt-mac')
    expect(findSignInPlace('__local__', PLACES, { taskId: 'task-x', outlet: 'report' })?.letterId).toBe('lt-mac')
    // Its own card (as the node, or as its writer) is the writer's to restate.
    expect(findSignInPlace('devbox', PLACES, { taskId: 'node-a', outlet: 'thread' })?.letterId).toBe('lt-2')
    // A letter naming its machine folds into that machine's letter in the store: only the others count.
    expect(findSignInPlace('devbox', PLACES.filter((p) => p.kind === 'letter'), { taskId: 'task-x', outlet: 'letter', foldsIntoLetters: true })).toBeNull()
    expect(findSignInPlace('devbox', PLACES, { taskId: 'task-x', outlet: 'letter', foldsIntoLetters: true })?.threadId).toBe('th-1')
    // An ask naming no machine meets every place.
    expect(findSignInPlace(null, PLACES, { taskId: 'task-x', outlet: 'choice' })?.letterId).toBe('lt-mac')
  })

  it('the same sign-in in other words is one: the machine named between "sign in" and "again"', () => {
    expect(isSignInAsk('Sign in on devbox again so I can deploy')).toBe(true)
    expect(isSignInAsk('Please log in to the build host once more')).toBe(true)
    expect(isSignInAsk('Review the login page copy before it ships')).toBe(false)
    // Prose about a sign-in, not an ask for one (review 2026-11-30).
    expect(isSignInAsk('The login page on the dev server broke again; roll back?')).toBe(false)
    expect(isSignInAsk('Logged in to the build host, the test failed again')).toBe(false)
  })

  it('a letter folded by machine skips only that machine\'s letters; one naming no machine still counts', () => {
    const noMachine: SignInPlace = { kind: 'letter', host: null, taskId: 'task-n', title: 'Sign in', words: 'Please run acmelogin again', letterId: 'lt-n', at: '2026-11-30T09:00:00Z' }
    expect(findSignInPlace('devbox', [PLACES[1]!, noMachine], { taskId: 'task-x', outlet: 'letter', foldsIntoLetters: true })?.letterId).toBe('lt-n')
    // Not folded (a reply in a letter's thread): that machine's letter counts too.
    expect(findSignInPlace('devbox', [PLACES[1]!], { taskId: 'task-x', outlet: 'letter' })?.letterId).toBe('lt-2')
  })

  it('a card another task wrote on the writer\'s own Threads still counts; a place with no time goes last', () => {
    const onMine: SignInPlace = { ...PLACES[0]!, taskId: 'worker-w', node: 'lead-l', threadId: 'th-w' }
    expect(findSignInPlace('devbox', [onMine], { taskId: 'lead-l', outlet: 'letter' })?.threadId).toBe('th-w')
    const undated: SignInPlace = { ...PLACES[1]!, letterId: 'lt-u', at: undefined }
    expect(findSignInPlace('devbox', [undated, PLACES[1]!], { taskId: 'task-x', outlet: 'report' })?.letterId).toBe('lt-2')
  })

  it('the refusal names the place and the machine', () => {
    const msg = signInPlaceMessage(PLACES[0]!, 'devbox', 'Not sent')
    expect(msg).toContain('the card "Push waits on devbox" (thread th-1) on the Threads of node-a')
    expect(msg).toContain('already asks the user to sign devbox in')
    expect(msg).toContain('same_ask_reason')
    expect(signInPlaceMessage(PLACES[2]!, '__local__', 'Not put on the user')).toContain(`sign ${thisMachine()} in`)
  })
})

describe('every outlet and every place goes through the machine match', () => {
  it('the reader lists each kind of place', () => {
    const body = src('core/sign-in-places.ts')
    const kinds = [.../export type SignInPlaceKind = ([^;]+);/.exec(body)![1]!.matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort()
    expect(kinds).toEqual(['letter', 'status', 'thread'])
    const reader = body.slice(body.indexOf('export async function readSignInPlaces'))
    for (const k of kinds) expect(reader, `readSignInPlaces makes no '${k}' place`).toContain(`kind: '${k}'`)
  })

  it('refuseSameAsk checks a sign-in in every outlet, with the ask\'s whole words; a letter naming its machine is checked too', () => {
    const tree = src('core/same-ask-tree.ts')
    const fn = tree.slice(tree.indexOf('export async function refuseSameAsk'), tree.indexOf('function restatesStanding'))
    // Unconditional: no outlet or credential scope skips it.
    expect(fn).toMatch(/\n {2}await refuseSignInAsk\(taskId, text, what, everything, \{\n\s+words: \[\.\.\.parts, decision\?\.more \?\? '', meaningWords \?\? ''\]/)
    const letter = tree.slice(tree.indexOf('export async function refuseSignInLetter'), tree.indexOf("const WHO: Record"))
    expect(letter).not.toMatch(/credentialAsk\.host !== '__local__'[^\n]*\) return/)
    expect(letter).toMatch(/scope: input\.credentialAsk/)
    const sign = tree.slice(tree.indexOf('async function refuseSignInAsk'), tree.indexOf('export async function refuseSignInLetter'))
    expect(sign).toMatch(/readSignInPlaces\(everything\)/)
    // The machine-blind sign-in state is read only for an ask naming this Mac (on any of its
    // machines: credentialAsk.also) or naming no machine.
    expect(sign).toMatch(/if \(!scope \|\| \(asksMacSignIn\(scope\) && credentialScopes\(scope\)\.every\(\(part\) => part\.host === '__local__'\)\)\) \{\n\s+const why = signInRefusal\(await readSignInState\(\)/)
    // An ask naming several machines meets the places of each.
    expect(sign).toMatch(/for \(const h of scope \? credentialScopes\(scope\)/)
  })
})
