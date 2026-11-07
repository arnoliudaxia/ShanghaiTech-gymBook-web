import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'

const defaultRoot = fileURLToPath(new URL('../data/accounts/', import.meta.url))
const stores = new Map()
export const normalizeAccount = value => String(value ?? '').trim().normalize('NFKC').toLowerCase()
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const pick = (value, keys) => Object.fromEntries(keys.filter(k => value[k] !== undefined).map(k => [k, value[k]]))
const resultKeys = ['ok', 'state', 'step', 'requestId', 'quotaReleased', 'message', 'status', 'replayBlocked']

/** No legacy global data is consulted. One synchronous lock per authenticated account
 * is shared by all sessions and both mutation services; a non-expiring atomic
 * directory guard also excludes concurrent mutations from other processes. */
export function createAccountStore({ account, root = defaultRoot } = {}) {
  account = normalizeAccount(account)
  if (!account) throw new Error('Authenticated account required')
  const hash = createHash('sha256').update(account).digest('hex')
  const directory = path.resolve(root, hash)
  if (stores.has(directory)) return stores.get(directory)
  const file = path.join(directory, 'records.json')
  function read() {
    let state
    try { state = JSON.parse(fs.readFileSync(file, 'utf8')) }
    catch (error) { if (error.code === 'ENOENT') return { bookings: [], journal: {} }; throw new Error('Account store unavailable') }
    if (!Array.isArray(state.bookings) || !state.journal || typeof state.journal !== 'object' || Array.isArray(state.journal)) throw new Error('Account store invalid')
    return state
  }
  function write(state) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 })
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    fs.chmodSync(root, 0o700)
    fs.chmodSync(directory, 0o700)
    const tmp = path.join(directory, randomUUID() + '.tmp')
    let fd
    try {
      fd = fs.openSync(tmp, 'wx', 0o600)
      fs.writeFileSync(fd, JSON.stringify(state))
      fs.fsyncSync(fd)
      fs.closeSync(fd); fd = undefined
      fs.renameSync(tmp, file)
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
      try { fs.unlinkSync(tmp) } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
  }
  let locked = false
  const store = {
    lock: { acquire() {
      if (locked) return null
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
      fs.chmodSync(root, 0o700); fs.chmodSync(directory, 0o700)
      const guard = path.join(directory, '.mutation-lock')
      try { fs.mkdirSync(guard, { mode: 0o700 }) }
      catch (error) { if (error.code === 'EEXIST') return null; throw error }
      // Cross-process guard is deliberately not auto-expired: a crash must not
      // enable replay while another worker's mutation may still be in flight.
      locked = true
      let released = false
      return () => { if (released) return; fs.rmdirSync(guard); released = true; locked = false }
    } },
    journal: {
      get(key) { return read().journal[key] ?? null },
      set(key, value) { const state = read(); state.journal[key] = pick(value, resultKeys); write(state) },
    },
    listBookings() { return read().bookings },
    recordBooking(entry) {
      const state = read()
      const safe = pick(entry, ['venueType', 'date', 'slot', 'siteId', 'requestId'])
      if (!safe.requestId || !state.bookings.some(b => String(b.requestId) === String(safe.requestId))) {
        state.bookings.push({ ...safe, applyDate: today(), at: new Date().toISOString() })
        write(state)
      }
    },
    markBookingCancellation(requestId, result) {
      const state = read()
      for (const row of state.bookings) if (String(row.requestId) === String(requestId)) row.cancellation = { ...pick(result, resultKeys), at: new Date().toISOString() }
      write(state)
    },
  }
  // Fail closed on corrupt storage before creating a usable mutation service.
  read()
  stores.set(directory, store)
  return store
}
