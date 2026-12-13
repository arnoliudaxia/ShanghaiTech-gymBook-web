import test from 'node:test'
import assert from 'node:assert/strict'
import { BookingError, buildPayload, slotTimes, createBookingService } from '../src/booking.js'
import { shanghaiNow } from '../../shared/booking-date.mjs'

const options = slot => ({ venue: '网球场', date: shanghaiNow().date, slot, siteId: '63_25', people: 1, owner: '测试', phone: '12345678' })
const invalidSlots = ['01', '1.0', '1e0', '+1', ' 1', '1 ', '1\n', '1\r\n', '0x1', '１', '', true, false, null, undefined, 1.5, 0, -1, 12, NaN, Infinity, [], [1], {}]

function fixture() {
  let posts = 0, authentications = 0, reads = 0, writes = 0, acquisitions = 0
  const journal = new Map()
  const service = createBookingService({
    ensureSession: async () => { authentications++; return 'fake-cookie' },
    oaReadonlyFetch: async () => { throw Error('Unexpected readonly request') },
    listBookings: () => [], recordBooking: () => { throw Error('Unknown must not be recorded as success') }, markBookingCancellation: () => {},
    lock: { acquire() { acquisitions++; return () => {} } },
    journal: {
      get(key) { reads++; return journal.get(key) },
      set(key, value) { writes++; journal.set(key, value) },
    },
    transport: async (_url, init) => {
      assert.equal(init.method, 'POST')
      assert.equal(new URLSearchParams(init.body).get('field31902'), '1')
      posts++
      throw Error('Connection lost after POST sent')
    },
  })
  return { service, counts: () => ({ posts, authentications, reads, writes, acquisitions, intents: journal.size }) }
}

const payload = slot => ({ ...buildPayload(options(1)), field31902: slot, field31876: '999', workflowid: '43364', formid: '-248' })

test('buildPayload and slotTimes accept only canonical slot numbers/strings and emit canonical wire values', () => {
  for (let slot = 1; slot <= 11; slot++) {
    for (const input of [slot, String(slot)]) {
      assert.equal(buildPayload(options(input)).field31902, String(slot))
      assert.deepEqual(slotTimes(input), slotTimes(slot))
    }
  }
  for (const slot of invalidSlots) {
    assert.throws(() => buildPayload(options(slot)), BookingError)
    assert.throws(() => slotTimes(slot), BookingError)
  }
})

test('invalid direct wire slots fail before authentication, locking, journal access, or mutation', async () => {
  const f = fixture()
  for (const slot of invalidSlots) await assert.rejects(f.service.submitBooking(payload(slot)), BookingError)
  assert.deepEqual(f.counts(), { posts: 0, authentications: 0, reads: 0, writes: 0, acquisitions: 0, intents: 0 })
})

test('unknown booking cannot be replayed via 01/1.0 aliases; numeric/string canonical slots share one intent', async () => {
  for (const initial of [1, '1']) {
    const f = fixture()
    assert.equal((await f.service.submitBooking(payload(initial))).state, 'unknown')
    const afterPost = f.counts()
    assert.equal(afterPost.posts, 1)
    for (const slot of invalidSlots) await assert.rejects(f.service.submitBooking(payload(slot)), BookingError)
    assert.deepEqual(f.counts(), afterPost, 'aliases must be rejected before any dependencies are invoked')
    for (const slot of [1, '1']) {
      const blocked = await f.service.submitBooking(payload(slot))
      assert.equal(blocked.state, 'unknown'); assert.equal(blocked.replayBlocked, true)
    }
    assert.equal(f.counts().posts, 1)
    assert.equal(f.counts().intents, 1)
    assert.equal(f.counts().authentications, 1)
  }
})
