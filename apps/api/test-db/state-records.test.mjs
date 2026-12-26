// The record store against a real Postgres: what two processes save at the same time is kept.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canonical, joinRecords, mergeRecord, splitState } from '../dist/storage-records.js'
import { onNewDatabase } from './harness.mjs'

const day = new Date().toISOString().slice(0, 10)
const agent = (id, more = {}) => ({ id, name: id, permissions: { dailyCapUsd: 10, payeeAllowlist: ['a', 'b'], frozen: false }, activity: [], followers: [], createdAt: 'x', ...more })
const DOC = {
  agents: [agent('agent_1', { spendDate: day, spentTodayUsd: 5 }), agent('agent_2', { name: 'emoji \u{1F600} "quoted"' })],
  wallets: [{ address: '0xA', agentId: 'agent_1' }, { address: '0xA', agentId: 'agent_2' }, { address: '', agentId: null }],
  instructions: [{ id: 'ix_1', agentId: 'agent_1', status: 'pending_approval', amountUsd: 1 }],
  tasks: [{ id: 'task_1', status: 'open' }],
  audits: { agent_1: [{ id: 'aud_1', verdict: 'ALLOW' }, { id: 'aud_2', verdict: 'DENY' }] },
  meters: { agent_1: { checks: 2, allow: 1, deny: 1, bySurface: { trade: 2 }, firstAt: '2026-01-01', lastAt: '2026-01-02' } },
  feedback: { agent_1: [{ id: 'fb_1', score: 9 }] },
  semanticQuota: { 'a/b\n@x.com': { day, used: 3 } },
  users: { 'a@x.com': { subject: 'a@x.com', createdAt: 'x', updatedAt: 'x' } },
}
const seed = (db, doc = DOC) =>
  db.query('CREATE TABLE IF NOT EXISTS app_state (id text PRIMARY KEY, data jsonb NOT NULL)').then(() => db.query("INSERT INTO app_state VALUES ('platform', $1) ON CONFLICT (id) DO UPDATE SET data = $1", [JSON.stringify(doc)]))
const rowsOf = async (db) => (await db.query('SELECT kind, id, data AS value FROM state_records WHERE NOT deleted ORDER BY seq')).rows
const asKept = async (db) => joinRecords(await rowsOf(db))
const mirror = async (db) => {
  const { _records, ...doc } = (await db.query("SELECT data FROM app_state WHERE id = 'platform'")).rows[0].data
  return { marked: _records !== undefined, doc }
}
/** The same records, whatever order two processes put the ones they added at the same time in. */
const sameRecords = (a, b) => equal(...[a, b].map((s) => [...splitState(s)].sort(([x], [y]) => (x < y ? -1 : 1))))
const equal = (a, b, why) => assert.equal(canonical(a), canonical(b), why)

test('the document store loses what the old process saves during a deploy (what the record store is for)', () =>
  onNewDatabase(async ({ db, start }) => {
    await seed(db)
    const [old, fresh] = [await start('document'), await start('document')]
    assert.deepEqual(await old.run("state.tasks.push({ id: 'from_old' }); return save()"), { ok: true })
    assert.deepEqual(await fresh.run("state.tasks.push({ id: 'from_new' }); return save()"), { ok: true })
    assert.deepEqual((await mirror(db)).doc.tasks.map((t) => t.id), ['task_1', 'from_new'])
  }))

test('a document is read into records whole, in its order, and kept as it was', () =>
  onNewDatabase(async ({ db, start }) => {
    await seed(db)
    const p = await start('records')
    equal(await p.run('return state'), DOC)
    equal(await asKept(db), DOC)
    const { marked, doc } = await mirror(db)
    assert.equal(marked, true)
    equal(doc, DOC)
    const copies = await db.query("SELECT data FROM app_state WHERE id LIKE 'platform-before-records-%'")
    assert.equal(copies.rows.length, 1)
    equal(copies.rows[0].data, DOC)
    // A second start reads the records and imports nothing again.
    equal(await (await start('records')).run('return state'), DOC)
    assert.equal((await db.query('SELECT 1 FROM app_state')).rows.length, 2)
  }))

test('two processes saving side by side keep both changes, in the rows, in the document and in both memories', () =>
  onNewDatabase(async ({ db, start }) => {
    await seed(db)
    const [old, fresh] = [await start('records'), await start('records')]
    await old.run(`
      state.tasks.push({ id: 'from_old' })
      state.agents[0].spentTodayUsd += 3
      state.agents[0].permissions.frozen = true
      state.instructions[0].txHash = '0xpaid'
      state.audits.agent_1.push({ id: 'aud_old' })
      state.meters.agent_1 = { ...state.meters.agent_1, checks: 3 }
      return save()`)
    assert.deepEqual(
      await fresh.run(`
      globalThis.held = state.agents[0]
      state.tasks.push({ id: 'from_new' })
      state.agents[0].spentTodayUsd += 4
      state.agents[0].permissions.payeeAllowlist = ['b', 'c']
      state.instructions[0].status = 'executed_onchain'
      state.audits.agent_1.push({ id: 'aud_new' })
      state.meters.agent_1 = { ...state.meters.agent_1, checks: 4 }
      return save()`),
      { ok: true },
    )
    const kept = await asKept(db)
    assert.deepEqual(kept.tasks.map((t) => t.id), ['task_1', 'from_old', 'from_new'])
    assert.equal(kept.agents[0].spentTodayUsd, 12, 'both spends count against the day')
    assert.equal(kept.agents[0].permissions.frozen, true, 'a freeze is not undone by the other process')
    assert.deepEqual(kept.agents[0].permissions.payeeAllowlist, ['b', 'c'], 'a payee that was removed stays removed')
    assert.deepEqual([kept.instructions[0].txHash, kept.instructions[0].status], ['0xpaid', 'executed_onchain'])
    assert.deepEqual(kept.audits.agent_1.map((a) => a.id), ['aud_1', 'aud_2', 'aud_old', 'aud_new'])
    assert.equal(kept.meters.agent_1.checks, 5)
    sameRecords((await mirror(db)).doc, kept)
    sameRecords(await fresh.run('return state'), kept)
    assert.equal(await fresh.run('return globalThis.held === state.agents[0]'), true, 'code holding a record sees the merged one')
    await old.run('return save()')
    sameRecords(await old.run('return state'), kept)
  }))

test('a save with nothing new writes no row, and a change writes one', () =>
  onNewDatabase(async ({ db, start }) => {
    await seed(db)
    const [a, b] = [await start('records'), await start('records')]
    const rev = async () => Number((await db.query('SELECT max(rev) AS rev FROM state_records')).rows[0].rev)
    const before = await rev()
    for (const p of [a, b, a, b]) await p.run('return save()')
    assert.equal(await rev(), before)
    await a.run("state.agents[1].name = 'renamed'; return save()")
    const written = await rev()
    for (const p of [b, a, b, a]) await p.run('return save()')
    assert.equal((await db.query('SELECT 1 FROM state_records WHERE rev > $1', [before])).rows.length, 1)
    assert.equal(await rev(), written, 'taking in a row does not write it back')
    assert.equal(await b.run('return state.agents[1].name'), 'renamed')
  }))

test('a deletion reaches the other process, and does not win over a change made there', () =>
  onNewDatabase(async ({ db, start }) => {
    await seed(db, { ...DOC, users: { a: { n: 1 }, b: { n: 1 } } })
    const [a, b] = [await start('records'), await start('records')]
    await b.run('state.users.b.n = 2')
    await a.run('delete state.users.a; delete state.users.b; return save()')
    await b.run('return save()')
    await a.run('return save()')
    for (const p of [a, b]) assert.deepEqual(await p.run('return state.users'), { b: { n: 2 } })
    assert.deepEqual((await asKept(db)).users, { b: { n: 2 } })
  }))

test('many saves from three processes at once are all kept', () =>
  onNewDatabase(async ({ db, start }) => {
    await seed(db)
    const all = await Promise.all(['p', 'q', 'r'].map(() => start('records')))
    const results = await Promise.all(
      all.map((p, i) =>
        p.run(`const out = []
          for (let n = 0; n < 25; n++) { state.tasks.push({ id: 'task_${i}_' + n }); state.agents[0].spentTodayUsd += 1; out.push((await save()).ok) }
          return out.every(Boolean)`),
      ),
    )
    assert.deepEqual(results, [true, true, true])
    const kept = await asKept(db)
    assert.equal(new Set(kept.tasks.map((t) => t.id)).size, 76)
    assert.equal(kept.tasks.length, 76)
    assert.equal(kept.agents[0].spentTodayUsd, 80)
  }))

test('a write that fails part way changes nothing, and the next save carries it', () =>
  onNewDatabase(async ({ db, start }) => {
    await seed(db)
    const p = await start('records')
    await db.query("ALTER TABLE state_records ADD CONSTRAINT no_task CHECK (kind <> 'tasks' OR id <> 'refused')")
    const failed = await p.run("state.agents[0].name = 'first'; state.tasks.push({ id: 'refused' }); return save()")
    assert.equal(failed.ok, false)
    equal(await asKept(db), DOC)
    equal((await mirror(db)).doc, DOC)
    await db.query('ALTER TABLE state_records DROP CONSTRAINT no_task')
    assert.deepEqual(await p.run('return save()'), { ok: true })
    const kept = await asKept(db)
    assert.deepEqual([kept.agents[0].name, kept.tasks.length], ['first', 2])
  }))

test('a commit whose answer is lost is not counted twice', () =>
  onNewDatabase(async ({ db, start }) => {
    await seed(db)
    const p = await start('records')
    const lost = await p.run(`
      const pg = (await import('pg')).default
      const query = pg.Client.prototype.query
      pg.Client.prototype.query = function (text, ...rest) {
        const sent = query.call(this, text, ...rest)
        if (text !== 'COMMIT') return sent
        pg.Client.prototype.query = query
        return sent.then(() => { throw new Error('the answer was lost') })
      }
      state.agents[0].spentTodayUsd += 7
      return save()`)
    assert.equal(lost.ok, false)
    assert.deepEqual(await p.run('return save()'), { ok: true })
    assert.equal(await p.run('return state.agents[0].spentTodayUsd'), 12)
    assert.equal((await asKept(db)).agents[0].spentTodayUsd, 12)
  }))

test('going back to the document and forward again loses nothing', () =>
  onNewDatabase(async ({ db, start }) => {
    await seed(db)
    const first = await start('records')
    await first.run("state.tasks.push({ id: 'in_records' }); return save()")
    first.kill()
    const back = await start('document')
    assert.deepEqual(await back.run('return state.tasks.map((t) => t.id)'), ['task_1', 'in_records'])
    await back.run("state.tasks.push({ id: 'in_document' }); state.users = {}; return save()")
    back.kill()
    const again = await start('records')
    assert.deepEqual(await again.run('return state.tasks.map((t) => t.id)'), ['task_1', 'in_records', 'in_document'])
    assert.deepEqual((await asKept(db)).users, undefined)
    assert.equal((await db.query("SELECT 1 FROM app_state WHERE id LIKE 'platform-replaced-records-%'")).rows.length, 1)
  }))

test('a document written meanwhile by a process that does not know the records is kept and reported', () =>
  onNewDatabase(async ({ db, start }) => {
    await seed(db)
    const [plain, records] = [await start('document'), await start('records')]
    await plain.run("state.tasks.push({ id: 'late' }); return save()")
    await records.run("state.tasks.push({ id: 'mine' }); return save()")
    const kept = await db.query("SELECT data FROM app_state WHERE id LIKE 'platform-unmerged-%'")
    assert.deepEqual(kept.rows[0].data.tasks.map((t) => t.id), ['task_1', 'late'])
    assert.match(records.errors(), /does not know the state records wrote the state document/)
  }))

test('text a jsonb column refuses is stored replaced, and is not written again on every save', () =>
  onNewDatabase(async ({ db, start }) => {
    const p = await start('records')
    assert.deepEqual(await p.run("state.users['k\\ud83d'] = { note: 'a\\u0000b' }; return save()"), { ok: true })
    const rev = (await db.query('SELECT max(rev) AS rev FROM state_records')).rows[0].rev
    await p.run('return save()')
    assert.equal((await db.query('SELECT max(rev) AS rev FROM state_records')).rows[0].rev, rev)
    assert.deepEqual(await (await start('records')).run('return state.users'), { 'k\ufffd': { note: 'a\ufffdb' } })
  }))

test('a collection nobody listed is still stored', () => {
  const state = { ...DOC, invoices: [{ n: 1 }], flag: false }
  equal(joinRecords(splitState(state).values()), state)
})

test('two equal changes to a total both count, and two equal changes to anything else are one', () => {
  const was = { spendDate: day, spentTodayUsd: 5, name: 'a' }
  const now = { spendDate: day, spentTodayUsd: 6, name: 'b' }
  assert.deepEqual(mergeRecord('agents', was, now, structuredClone(now)), { spendDate: day, spentTodayUsd: 7, name: 'b' })
})

test('a daily total is only added up within one day', () => {
  const yesterday = { spendDate: '2026-01-01', spentTodayUsd: 9 }
  assert.equal(mergeRecord('agents', yesterday, { spendDate: day, spentTodayUsd: 2 }, { spendDate: day, spentTodayUsd: 3 }).spentTodayUsd, 5)
  assert.equal(mergeRecord('agents', yesterday, { spendDate: day, spentTodayUsd: 2 }, { spendDate: '2026-01-01', spentTodayUsd: 10 }).spentTodayUsd, 2)
})
