/**
 * The state document as separate records, and how two processes' changes to it are merged.
 *
 * Pure: no database and no clock. storage.ts holds every statement and calls this file for the
 * three things a record store needs: cutting the state into records, putting it back together,
 * and merging what another process wrote into the state this one holds in memory.
 *
 * Why merging is needed at all: each process keeps the whole state in memory, and during a
 * deploy the old and the new one run side by side. With one document, whichever saved last
 * erased what the other had saved. With records, each save writes only what changed since the
 * last sync (`base`), after taking in what others wrote.
 */

/** Marks a document written by the record store, so a document written by anything else is told apart. */
export const MIRROR_KEY = '_records'

export type StateRecord = { kind: string; id: string; value: unknown }
export type RemoteRecord = StateRecord & { deleted: boolean }
type Doc = Record<string, unknown>
type Plain = Record<string, unknown>

/** Collections that are arrays, and the field that names an element. */
const LISTS: Record<string, string> = { agents: 'id', wallets: 'address', instructions: 'id', tasks: 'id' }
/** Collections that are objects with one record per key. */
const MAPS = new Set(['meters', 'semanticQuota', 'users'])
/** Collections that are objects of arrays: one record per element. */
const MAPS_OF_LISTS: Record<string, string> = { audits: 'id', feedback: 'id' }
/** Any other top-level field, whole. A collection added to State later is stored this way until it is listed above. */
const OTHER = 'other'

export const recordKey = (kind: string, id: string): string => `${kind}\n${id}`
const kindAndId = (key: string): [string, string] => {
  const cut = key.indexOf('\n')
  return [key.slice(0, cut), key.slice(cut + 1)]
}
const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A name as a record id holds it. Half of a surrogate pair becomes U+FFFD, as jsonbText writes it. */
const enc = (name: string): string => encodeURIComponent(name.replace(/[\ud800-\udfff]/gu, '\ufffd'))

/** Names for the elements of a list. A repeated or missing name gets a number, so no element is dropped. */
function namesOf(list: unknown[], field: string): string[] {
  const seen = new Map<string, number>()
  return list.map((el) => {
    const raw = isPlain(el) ? el[field] : undefined
    const name = enc(typeof raw === 'string' ? raw : '')
    const n = (seen.get(name) ?? 0) + 1
    seen.set(name, n)
    return n === 1 && name !== '' ? name : `${name}#${n}`
  })
}

/** Stored rows as a sync with them: under the ids they are stored with, whatever the state would name them now. */
export const baseOf = (rows: StateRecord[]): Map<string, string> => new Map(rows.map((r) => [recordKey(r.kind, r.id), JSON.stringify(r.value)]))

/** Cut the state into records, in the order the state holds them. */
export function splitState(state: Doc): Map<string, StateRecord> {
  const out = new Map<string, StateRecord>()
  const add = (kind: string, id: string, value: unknown) => {
    // undefined has no JSON text, so there is nothing to store, as in the document.
    if (value !== undefined) out.set(recordKey(kind, id), { kind, id, value })
  }
  for (const [field, held] of Object.entries(state)) {
    if (field === MIRROR_KEY) continue
    if (LISTS[field] && Array.isArray(held)) {
      const names = namesOf(held, LISTS[field])
      held.forEach((el, i) => add(field, names[i], el))
    } else if (MAPS.has(field) && isPlain(held)) {
      for (const [k, v] of Object.entries(held)) add(field, enc(k), v)
    } else if (MAPS_OF_LISTS[field] && isPlain(held) && Object.values(held).every(Array.isArray)) {
      for (const [k, list] of Object.entries(held)) {
        const names = namesOf(list as unknown[], MAPS_OF_LISTS[field])
        ;(list as unknown[]).forEach((el, i) => add(field, `${enc(k)}/${names[i]}`, el))
      }
    } else {
      add(OTHER, enc(field), held)
    }
  }
  return out
}

/** Put one record into the state, in place of the one it held under that name or at the end. */
function put(state: Doc, held: Map<string, StateRecord>, r: StateRecord): void {
  const before = held.get(recordKey(r.kind, r.id))?.value
  // Code that is waiting on something may hold this very object, so it is changed in place.
  if (isPlain(before) && isPlain(r.value)) {
    // Every key goes first, so the keys end up in the order `base` has them and nothing reads as changed.
    for (const k of Object.keys(before)) delete before[k]
    Object.assign(before, r.value)
    return
  }
  if (LISTS[r.kind]) {
    const list = (state[r.kind] ??= []) as unknown[]
    const at = before === undefined ? -1 : list.indexOf(before)
    if (at === -1) list.push(r.value)
    else list[at] = r.value
  } else if (MAPS.has(r.kind)) {
    ;((state[r.kind] ??= {}) as Plain)[decodeURIComponent(r.id)] = r.value
  } else if (MAPS_OF_LISTS[r.kind]) {
    const map = (state[r.kind] ??= {}) as Record<string, unknown[]>
    const list = (map[decodeURIComponent(r.id.slice(0, r.id.indexOf('/')))] ??= [])
    const at = before === undefined ? -1 : list.indexOf(before)
    if (at === -1) list.push(r.value)
    else list[at] = r.value
  } else {
    state[decodeURIComponent(r.id)] = r.value
  }
}

function drop(state: Doc, held: StateRecord): void {
  if (LISTS[held.kind]) {
    const list = state[held.kind] as unknown[]
    list.splice(list.indexOf(held.value), 1)
  } else if (MAPS.has(held.kind)) {
    delete (state[held.kind] as Plain)[decodeURIComponent(held.id)]
  } else if (MAPS_OF_LISTS[held.kind]) {
    const list = (state[held.kind] as Record<string, unknown[]>)[decodeURIComponent(held.id.slice(0, held.id.indexOf('/')))]
    list.splice(list.indexOf(held.value), 1)
  } else {
    delete state[decodeURIComponent(held.id)]
  }
}

/** The state the records describe. Records come in the order they were first stored. */
export function joinRecords(records: Iterable<StateRecord>): Doc {
  const state: Doc = {}
  const none = new Map<string, StateRecord>()
  for (const r of records) put(state, none, r)
  return state
}

/** JSON text with the keys in one order. jsonb does not keep the order an object was written in. */
export function canonical(v: unknown): string | undefined {
  return JSON.stringify(v, (_k, x: unknown) => (isPlain(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x))
}
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b)

/**
 * Whether a number both sides changed is a running total, so both changes count. The spend of a
 * day and the free searches of a day only add up within the same day.
 */
function addsUp(kind: string, path: string[], mine: Plain, theirs: Plain): boolean {
  if (kind === 'meters') return true
  if (kind === 'agents') return path.length === 1 && path[0] === 'spentTodayUsd' && mine.spendDate === theirs.spendDate
  if (kind === 'semanticQuota') return path.length === 1 && path[0] === 'used' && mine.day === theirs.day
  return false
}

/** The day a daily total in `base` belongs to is over, so the total both sides started from is zero. */
const startedFresh = (kind: string, base: unknown, mine: Plain): boolean =>
  (kind === 'agents' && isPlain(base) && base.spendDate !== mine.spendDate) || (kind === 'semanticQuota' && isPlain(base) && base.day !== mine.day)

/**
 * Merge two versions of one record that both started from `base`. A field only one side changed
 * keeps that change. Lists keep what each side added and drop what each side removed. Where both
 * changed one plain value to different things, mine is kept and the field is named in `clashes`.
 */
export function mergeRecord(kind: string, base: unknown, mine: unknown, theirs: unknown, clashes: string[] = []): unknown {
  const merge = (b: unknown, m: unknown, t: unknown, path: string[]): unknown => {
    if (same(t, b)) return m
    if (same(m, b)) return t
    // Equal is not yet the same change: two payments of 1 USD each leave both sides at the same total.
    if (isPlain(m) && isPlain(t)) {
      const from = isPlain(b) ? b : {}
      const out: Plain = {}
      for (const k of new Set([...Object.keys(m), ...Object.keys(t)])) {
        const v = merge(from[k], m[k], t[k], [...path, k])
        if (v !== undefined) out[k] = v
      }
      return out
    }
    if (Array.isArray(m) && Array.isArray(t)) {
      const texts = (v: unknown) => new Set((Array.isArray(v) ? v : []).map(canonical))
      const [was, mineNow, theirsNow] = [texts(b), texts(m), texts(t)]
      const kept = t.filter((el) => mineNow.has(canonical(el)) || !was.has(canonical(el)))
      return [...kept, ...m.filter((el) => !theirsNow.has(canonical(el)) && !was.has(canonical(el)))]
    }
    if (typeof m === 'number' && typeof t === 'number' && isPlain(mine) && isPlain(theirs) && addsUp(kind, path, mine, theirs)) {
      const from = typeof b === 'number' && !startedFresh(kind, base, mine) ? b : 0
      return Math.max(0, m + t - from)
    }
    if (same(m, t)) return m
    if (kind === 'meters' && typeof m === 'string' && typeof t === 'string') {
      // The two times a meter keeps: when it first counted and when it last did.
      return path[0] === 'firstAt' ? (m < t ? m : t) : m > t ? m : t
    }
    clashes.push(path.join('.'))
    return m
  }
  return merge(base, mine, theirs, [])
}

/**
 * Take what other processes wrote into `state`, in place, and move `base` to it. What this
 * process changed and has not written yet stays, so it still differs from `base` and the next
 * write carries it. Returns the values both sides changed, where this side's was kept.
 */
export function takeIn(state: Doc, base: Map<string, string>, remote: RemoteRecord[]): string[] {
  const clashes: string[] = []
  const held = splitState(state)
  for (const r of remote) {
    const key = recordKey(r.kind, r.id)
    const was = base.get(key)
    const mine = held.get(key)
    const changedHere = mine === undefined ? was !== undefined : JSON.stringify(mine.value) !== was
    if (r.deleted) {
      base.delete(key)
      if (mine && !changedHere) drop(state, mine)
      continue
    }
    base.set(key, JSON.stringify(r.value))
    if (mine === undefined) {
      // Deleted here and not touched there: the next write deletes it. Changed there: the change stays.
      if (!(was !== undefined && same(JSON.parse(was), r.value))) put(state, held, r)
      continue
    }
    const fields: string[] = []
    const value = changedHere ? mergeRecord(r.kind, was === undefined ? undefined : JSON.parse(was), mine.value, r.value, fields) : r.value
    for (const f of fields) clashes.push(`${r.kind} ${r.id} ${f}`)
    put(state, held, { ...r, value: structuredClone(value) })
  }
  return clashes
}

/** What has to be written so the store holds `state`: the records that differ from `base`, and the ones that are gone. */
export function changesSince(state: Doc, base: Map<string, string>): { write: (StateRecord & { text: string })[]; remove: { kind: string; id: string }[] } {
  const now = splitState(state)
  const write = []
  for (const [key, r] of now) {
    const text = JSON.stringify(r.value)
    if (base.get(key) !== text) write.push({ ...r, text })
  }
  const remove = [...base.keys()].filter((key) => !now.has(key)).map((key) => {
    const [kind, id] = kindAndId(key)
    return { kind, id }
  })
  return { write, remove }
}
