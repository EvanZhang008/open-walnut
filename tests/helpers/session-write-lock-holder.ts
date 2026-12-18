/**
 * Another process takes a session store's write lock (BEGIN IMMEDIATE and one write) and keeps it
 * until `release()`; resolves once it holds it. A real second process: the lock is SQLite's own,
 * as another Walnut process or a CLI would hold it.
 */
import { spawn } from 'node:child_process'

export async function holdWriteLock(dbPath: string): Promise<{ release: () => Promise<void> }> {
  const holder = spawn(process.execPath, ['-e', `
    const { Database } = require('bun:sqlite')
    const db = new Database(${JSON.stringify(dbPath)})
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('BEGIN IMMEDIATE'); db.exec("UPDATE sessions SET title = title WHERE claude_session_id = 'none'")
    console.log('locked')
    process.stdin.once('data', () => { db.exec('COMMIT'); db.close(); process.exit(0) })
  `], { stdio: ['pipe', 'pipe', 'inherit'] })
  await new Promise<void>((resolve, reject) => {
    holder.stdout!.on('data', (d) => { if (String(d).includes('locked')) resolve() })
    holder.once('exit', (code) => reject(new Error(`the lock holder exited with code ${code} before it held the lock`)))
  })
  const exited = new Promise<void>((resolve) => holder.once('exit', () => resolve()))
  return { release: async () => { holder.stdin!.end('go\n'); await exited } }
}
