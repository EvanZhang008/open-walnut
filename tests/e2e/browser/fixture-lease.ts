/**
 * A lease on one shared fixture record, held by one test at a time across every worker of a run.
 *
 * The fixture server has ONE record per fixture session, and a spec that writes one resets it
 * first. Run fullyParallel, another worker's reset landed in the middle of a test: N39's
 * `Removed · Undo` placeholder was drawn, then went 2.5 s later when three other tests of the
 * dense session reset it on their workers (2026-11-02, session-thread-fixes-r3 on CI). So a reset
 * takes the session's lease first and keeps it until its test ends.
 *
 * A lease is a file made with O_EXCL in the run's temp dir, naming the worker that holds it; one
 * whose worker is gone, or older than a test can run, is broken. Waiting for it adds to the test's
 * time limit, so a queue of tests on one session never times one of them out. A test that holds
 * leases takes one more in key order (fixture-lease-order.ts), so two tests never wait on each
 * other.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test as base } from '@playwright/test'
import { waitOutsideBudget } from './wait-budget'
import { takeInOrder, type HeldLease, type LeaseOps } from './fixture-lease-order'

// One fixture server's records: a run has one server per worker slot (pw-fixture-servers.ts).
const DIR = path.join(os.tmpdir(), `walnut-pw-fixture-leases-${process.env.PW_TEST_PORT ?? 3457}`)
/** Longer than any test may run (the longest set timeout is 300 s, plus retries of hooks). */
const STALE_MS = 15 * 60_000
const WAIT_LIMIT_MS = 10 * 60_000

interface Held { file: string; key: string }
let held: HeldLease[] | null = null

const fileOf = (key: string) => path.join(DIR, `${encodeURIComponent(key)}.lease`)

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}

function tryTake(file: string, owner: string): boolean {
  try {
    const fd = fs.openSync(file, 'wx')
    fs.writeSync(fd, owner)
    fs.closeSync(fd)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
  }
  try {
    const { pid, at } = JSON.parse(fs.readFileSync(file, 'utf8')) as { pid: number; at: number }
    if (!alive(pid) || Date.now() - at > STALE_MS) fs.rmSync(file, { force: true })
  } catch {
    // Half written by its taker, or gone already: look again on the next turn.
  }
  return false
}

const ownerNow = (): string => JSON.stringify({ pid: process.pid, at: Date.now(), test: base.info().titlePath.join(' > ') })

async function take(key: string): Promise<Held> {
  fs.mkdirSync(DIR, { recursive: true })
  const file = fileOf(key)
  const info = base.info()
  const owner = ownerNow()
  const start = Date.now()
  // Room to wait first, the budget plus the wait after, kept across a later test.setTimeout of the
  // test (wait-budget.ts).
  await waitOutsideBudget(info, WAIT_LIMIT_MS, async () => {
    while (!tryTake(file, owner)) {
      if (Date.now() - start > WAIT_LIMIT_MS) {
        const holder = (() => { try { return fs.readFileSync(file, 'utf8') } catch { return 'gone' } })()
        throw new Error(`waited ${WAIT_LIMIT_MS / 1000} s for the fixture lease on ${key}, held by ${holder}`)
      }
      await new Promise((r) => setTimeout(r, 150))
    }
  })
  return { file, key }
}

/** One more lease for a test that holds some: in key order, so two tests never wait on each other. */
const inTest: LeaseOps = {
  // Twice: a first try that found a dead holder's lease breaks it and says no.
  tryTake: (key) => { fs.mkdirSync(DIR, { recursive: true }); return tryTake(fileOf(key), ownerNow()) || tryTake(fileOf(key), ownerNow()) },
  take: async (key) => { await take(key) },
  release: (key) => { fs.rmSync(fileOf(key), { force: true }) },
}

/**
 * Run `write` under the lease on `key`. Inside a test (its hooks included) the lease stays until
 * the test ends, so nobody resets the record under it; in a beforeAll / afterAll it is held for the
 * write alone, and so it is in a test that does not come from `test` here (threads-helpers.ts
 * re-exports it; tests/scripts/browser-spec-ratchets.test.ts holds every resetting spec to it).
 */
export async function withFixtureLease<T>(key: string, write: () => Promise<T>): Promise<T> {
  if (held) {
    if (!held.some((one) => one.key === key)) await takeInOrder(held, key, write, inTest)
    return write()
  }
  const lease = await take(key)
  try { return await write() } finally { fs.rmSync(lease.file, { force: true }) }
}

/** `test` whose every test lets its fixture leases go when it ends. */
export const test = base.extend<{ fixtureLeases: void }>({
  fixtureLeases: [async ({}, use) => {
    held = []
    try {
      await use()
    } finally {
      for (const one of held ?? []) fs.rmSync(fileOf(one.key), { force: true })
      held = null
    }
  }, { auto: true }],
})
