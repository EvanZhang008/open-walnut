/**
 * A database that wrote, replaced and dropped rows of every size, so SQLite keeps some of the dropped
 * text where a page split left it. Made-up text only.
 */
import Database from '../../src/lib/sqlite.js'

/** The word every dropped row held. */
export const DROPPED = 'wombatlighthousesecret'

/** The same numbers each run. */
export function numbers(seed: number): (n: number) => number {
  let x = seed
  return (n) => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return Math.floor((x / 2 ** 32) * n) }
}

/** Rows of every size, a third of them holding the word, written, replaced and at last dropped. */
export function churned(file: string, seed: number): InstanceType<typeof Database> {
  const rnd = numbers(seed)
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = OFF')
  db.exec(`CREATE TABLE d (id INTEGER PRIMARY KEY, ref TEXT UNIQUE, body TEXT);
    CREATE VIRTUAL TABLE t USING fts5(body, content='', contentless_delete=1)`)
  const row = db.prepare('INSERT INTO d VALUES (?, ?, ?)')
  const words = db.prepare('INSERT INTO t (rowid, body) VALUES (?, ?)')
  const held: number[] = []
  let id = 0
  const add = (word: string) => {
    id++
    const size = [60, 300, 900, 3000, 9000][rnd(5)]!
    let body = ''
    while (body.length < size) body += ` ${word} w${rnd(30_000).toString(36)}`
    row.run(id, `${word}/${rnd(1e9)}/${id}`, body)
    words.run(id, body)
    if (word === DROPPED) held.push(id)
  }
  const drop = (i: number) => { db.prepare('DELETE FROM d WHERE id = ?').run(i); db.prepare('DELETE FROM t WHERE rowid = ?').run(i) }
  for (let k = 0; k < 150; k++) {
    add(k % 3 === 0 ? DROPPED : 'plain')
    if (rnd(4) === 0 && held.length) { drop(held.splice(rnd(held.length), 1)[0]!); add(DROPPED) }
  }
  for (const i of held) drop(i)
  return db
}
