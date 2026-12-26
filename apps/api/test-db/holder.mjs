// The process startBackend starts: loads the state as the backend does and runs what it is sent.
import { initState } from '../dist/platform.js'
import { saveDurably, state } from '../dist/platform/core.js'

const save = () => saveDurably(state)
process.on('message', async (code) => {
  try {
    const value = await new Function('state', 'save', `return (async () => { ${code} })()`)(state, save)
    process.send({ value: value ?? null })
  } catch (e) {
    process.send({ error: String(e?.stack ?? e) })
  }
})
await initState()
process.send({ value: 'ready' })
