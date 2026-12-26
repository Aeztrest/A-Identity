// Shared by the tests in this folder. They need a Postgres of their own: TEST_DATABASE_URL, on
// this machine only, with the right to create databases. DATABASE_URL is never read, so a shell
// that has the production one set cannot point a test at it.
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const server = process.env.TEST_DATABASE_URL
if (!server) throw new Error('Set TEST_DATABASE_URL to a local Postgres, for example postgres://postgres:postgres@127.0.0.1:5432/postgres')
if (!['localhost', '127.0.0.1'].includes(new URL(server).hostname)) throw new Error('TEST_DATABASE_URL must name this machine: these tests create and drop databases')

/** Run `use` with a new empty database, and drop it afterwards. */
export async function onNewDatabase(use) {
  const name = `a_identity_test_${randomBytes(6).toString('hex')}`
  const admin = new pg.Client(server)
  await admin.connect()
  await admin.query(`CREATE DATABASE ${name}`)
  const url = Object.assign(new URL(server), { pathname: `/${name}` }).href
  const db = new pg.Client(url)
  await db.connect()
  const processes = []
  try {
    await use({ url, db, start: (store) => startBackend(url, store).then((p) => (processes.push(p), p)) })
  } finally {
    for (const p of processes) p.kill()
    await db.end()
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`)
    await admin.end()
  }
}

/** One process holding the state, as the backend does. Every call runs `code` in it with `state` and `save` in scope. */
export async function startBackend(url, store) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./holder.mjs', import.meta.url))], {
    env: { ...process.env, DATABASE_URL: url, A_IDENTITY_STATE_STORE: store },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  })
  let stderr = ''
  child.stderr.on('data', (d) => (stderr += d))
  const answer = () =>
    new Promise((resolve, reject) => {
      const ended = (code) => reject(new Error(`the process exited with ${code}: ${stderr}`))
      child.once('exit', ended)
      child.once('message', (m) => {
        child.off('exit', ended)
        if (m.error) reject(new Error(m.error))
        else resolve(m.value)
      })
    })
  await answer()
  return {
    run: (code) => {
      const got = answer()
      child.send(code)
      return got
    },
    errors: () => stderr,
    kill: () => child.kill('SIGKILL'),
  }
}
