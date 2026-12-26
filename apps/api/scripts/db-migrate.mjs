/**
 * Apply the files in apps/api/migrations to DATABASE_URL, in order, each once.
 *
 *   npm run db:migrate              apply what is missing
 *   npm run db:migrate -- --status  list the files and change nothing
 *
 * Each file runs in one transaction with the row that records it, so a file that fails leaves
 * nothing behind. An applied file must not be edited: a changed one is refused, and a change to
 * the schema is a new file.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import pg from 'pg'
import { poolOptions } from '../dist/storage.js'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set, so there is no database to migrate.')
  process.exit(1)
}
const folder = new URL('../migrations/', import.meta.url)
const files = readdirSync(folder)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((name) => {
    const sql = readFileSync(new URL(name, folder), 'utf8')
    return { name, sql, sha256: createHash('sha256').update(sql).digest('hex') }
  })
const statusOnly = process.argv.includes('--status')
const { host, database } = new pg.Client(poolOptions(url))
console.log(`${statusOnly ? 'status of' : 'migrating'} ${database} on ${host}`)

const db = new pg.Client(poolOptions(url))
await db.connect()
try {
  if (!statusOnly) {
    // One runner at a time. Held by this session, so it ends with it.
    await db.query('SELECT pg_advisory_lock(7264002)')
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())')
  }
  const known = (await db.query("SELECT to_regclass('schema_migrations') IS NOT NULL AS known")).rows[0].known
  const applied = new Map(known ? (await db.query('SELECT name, sha256 FROM schema_migrations')).rows.map((r) => [r.name, r.sha256]) : [])
  for (const f of files) {
    if (applied.has(f.name) && applied.get(f.name) !== f.sha256) throw new Error(`${f.name} was changed after it was applied. Restore it and put the change in a new file.`)
  }
  for (const f of files) {
    if (applied.has(f.name) || statusOnly) {
      console.log(`${applied.has(f.name) ? 'applied' : 'missing'}  ${f.name}`)
      continue
    }
    await db.query('BEGIN')
    try {
      await db.query(f.sql)
      await db.query('INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)', [f.name, f.sha256])
      await db.query('COMMIT')
    } catch (e) {
      await db.query('ROLLBACK')
      throw new Error(`${f.name} failed and nothing of it was kept: ${e.message}`)
    }
    console.log(`applied  ${f.name}`)
  }
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
} finally {
  await db.end()
}
