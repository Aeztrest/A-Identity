// The migrations build the schema the backend expects, and running them on a database in use is safe.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { onNewDatabase } from './harness.mjs'

const script = fileURLToPath(new URL('../scripts/db-migrate.mjs', import.meta.url))
const migrate = (url, ...args) =>
  new Promise((resolve) => execFile(process.execPath, [script, ...args], { env: { ...process.env, DATABASE_URL: url } }, (e, out, err) => resolve({ code: e ? e.code : 0, out: out + err })))
/** Every column and index of every table, apart from the record of the migrations themselves. */
const schemaOf = async (db) => ({
  columns: (await db.query("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> 'schema_migrations' ORDER BY 1, 2")).rows,
  indexes: (await db.query("SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY 1")).rows,
})
/** Every read of storage.ts, each of which creates its own table. */
const TOUCH_ALL = `
  const s = await import(${JSON.stringify(new URL('../dist/storage.js', import.meta.url).href)})
  for (const [name, f] of Object.entries(s)) if (/^load(?!State$|VtpFlow$|OpenVtp|WaitingVtp)/.test(name)) await f()`

test('the migrations and the backend build the same schema', () =>
  onNewDatabase((migrated) =>
    onNewDatabase(async (grown) => {
      assert.equal((await migrate(migrated.url)).code, 0)
      await (await grown.start('records')).run(TOUCH_ALL)
      const schema = await schemaOf(grown.db)
      assert.equal(new Set(schema.columns.map((c) => c.table_name)).size, 11)
      assert.deepEqual(await schemaOf(migrated.db), schema)
    }),
  ))

test('migrating a database in use keeps its data, a second run changes nothing, and a status changes nothing', () =>
  onNewDatabase(async ({ url, db, start }) => {
    const p = await start('document')
    await p.run("state.tasks.push({ id: 'kept' }); return save()")
    assert.match((await migrate(url, '--status')).out, /missing {2}0001_baseline/)
    assert.equal((await db.query("SELECT to_regclass('schema_migrations') AS t")).rows[0].t, null)
    const both = await Promise.all([migrate(url), migrate(url)])
    assert.deepEqual(both.map((r) => r.code), [0, 0], both.map((r) => r.out).join())
    assert.deepEqual((await db.query("SELECT data->'tasks' AS t FROM app_state")).rows[0].t, [{ id: 'kept' }])
    assert.equal((await db.query('SELECT 1 FROM schema_migrations')).rows.length, 2)
  }))

test('a file that was changed after it was applied is refused', () =>
  onNewDatabase(async ({ url, db }) => {
    await migrate(url)
    await db.query("UPDATE schema_migrations SET sha256 = 'other' WHERE name = '0002_state_records.sql'")
    const r = await migrate(url)
    assert.equal(r.code, 1)
    assert.match(r.out, /0002_state_records\.sql was changed after it was applied/)
  }))
