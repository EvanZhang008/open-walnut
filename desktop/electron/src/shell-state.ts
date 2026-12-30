/** What the app keeps between launches, its log, and the test knobs (desktop/README.md names them). */
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

/** A test copy beside the person's own apps: under every window, never focused, no Dock icon. */
export const BACKGROUND = process.env.WALNUT_DESKTOP_E2E_BACKGROUND === '1'

export const PORTS: number[] = (process.env.WALNUT_DESKTOP_PORTS ?? '3456,4567')
  .split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 65536)

const LOG_MAX = 1_000_000

export function log(event: string, fields: Record<string, unknown> = {}): void {
  try {
    const file = path.join(app.getPath('userData'), 'desktop.log')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (fs.existsSync(file) && fs.statSync(file).size > LOG_MAX) fs.renameSync(file, file + '.1')
    fs.appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), event, ...fields }) + '\n')
  } catch { /* a log is never worth a failure */ }
}

export interface ShellState { bounds?: unknown; zoom?: number; reduceGlass?: boolean; dictation?: unknown; startedVersion?: string; choicesShared?: boolean }

const stateFile = (): string => path.join(app.getPath('userData'), 'window.json')

export function readState(): ShellState {
  try {
    const s: unknown = JSON.parse(fs.readFileSync(stateFile(), 'utf8'))
    return s && typeof s === 'object' ? s as ShellState : {}
  } catch { return {} }
}

export function saveState(change: ShellState): void {
  try {
    const tmp = stateFile() + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify({ ...readState(), ...change }))
    fs.renameSync(tmp, stateFile())
  } catch (err) { log('state_not_saved', { error: (err as Error).message }) }
}
