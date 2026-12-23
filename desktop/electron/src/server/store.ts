/**
 * What the installed app keeps of its setup, in the same files with the same words, so this app
 * goes on with it and that one can come back: config.json, server.pid and bootstrap.log in
 * ~/Library/Application Support/Walnut (configFilePath in desktop/main.swift).
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Setup } from './core'

export class SetupStore {
  constructor(readonly dir: string) { fs.mkdirSync(dir, { recursive: true }) }

  private file(name: string): string { return path.join(this.dir, name) }
  get installLog(): string { return this.file('bootstrap.log') }

  setup(): Setup | null {
    try {
      const s = JSON.parse(fs.readFileSync(this.file('config.json'), 'utf8')) as Partial<Record<keyof Setup, unknown>>
      if (typeof s.walnutHome !== 'string' || typeof s.walnutSourceDir !== 'string') return null
      return {
        walnutHome: s.walnutHome, walnutSourceDir: s.walnutSourceDir,
        ...(typeof s.runtimeDir === 'string' ? { runtimeDir: s.runtimeDir } : {}),
        ...(typeof s.appBuiltCheckout === 'string' ? { appBuiltCheckout: s.appBuiltCheckout } : {}),
      }
    } catch { return null }
  }
  save(setup: Setup): void { this.write('config.json', JSON.stringify(setup)) }
  forget(): void { fs.rmSync(this.file('config.json'), { force: true }) }

  /** The server this app started: how a later launch knows one that was left behind as its own. */
  pid(): number | null {
    try {
      const pid = Number(fs.readFileSync(this.file('server.pid'), 'utf8').trim())
      return Number.isInteger(pid) && pid > 1 ? pid : null
    } catch { return null }
  }
  keepPid(pid: number): void { this.write('server.pid', String(pid)) }
  clearPid(only?: number): void { if (only === undefined || this.pid() === only) fs.rmSync(this.file('server.pid'), { force: true }) }

  newInstallLog(): void { fs.rmSync(this.installLog, { force: true }) }
  addToInstallLog(step: string, output: string): void { try { fs.appendFileSync(this.installLog, `\n===== ${step} =====\n${output}\n`) } catch { /* the screen has it too */ } }

  private write(name: string, text: string): void {
    const tmp = this.file(name) + '.tmp'
    fs.writeFileSync(tmp, text)
    fs.renameSync(tmp, this.file(name))
  }
}
