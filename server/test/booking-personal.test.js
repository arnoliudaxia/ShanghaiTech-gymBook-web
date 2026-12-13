import test from 'node:test'
import assert from 'node:assert/strict'
import { createBookingService, buildPayload } from '../src/booking.js'
import { shanghaiNow } from '../../shared/booking-date.mjs'

function fixture({ afterVerification = () => {} } = {}) {
  let active = true, posts = 0
  const records = [], journal = new Map()
  let held = false
  const lock = { acquire() { if (held) return null; held = true; return () => { held = false } } }
  const payload = { ...buildPayload({ venue: '网球场', date: shanghaiNow().date, slot: 1, siteId: '63_25', people: 1, owner: '测试', phone: '12345678' }), workflowid: '43364', formid: '-248', field31876: '999' }
  const view = () => `https://oa.shanghaitech.edu.cn/workflow/request/ViewRequest.jsp?requestid=${12344 + posts}`
  const service = createBookingService({
    assertActive() { if (!active) throw Error('logged out') },
    ensureSession: async () => 'fake-cookie', oaReadonlyFetch: async () => { throw Error('No blank form during submit') },
    listBookings: () => records, recordBooking: entry => { records.push(entry) }, markBookingCancellation: () => {}, journal, lock,
    transport: async (url, init) => {
      if (init.method === 'POST') { posts++; return { res: new Response(`<script>wfforward('${view()}')</script>`), text: `<script>wfforward('${view()}')</script>` } }
      assert.equal(url, view())
      const text = Object.entries({ ...payload, requestid: String(12344 + posts) }).map(([k,v]) => `<input name="${k}" value="${v}">`).join('')
      afterVerification()
      return { res: new Response(text), text }
    },
  })
  return { service, records, journal, payload, lock, revoke: () => { active = false }, get posts() { return posts } }
}

test('confirmed result and ledger persist even when logout happens while completing an already-sent mutation', async () => {
  let f
  f = fixture({ afterVerification: () => f.revoke() })
  const result = await f.service.submitBooking(f.payload)
  assert.equal(result.state, 'ok'); assert.equal(result.requestId, '12345')
  assert.equal(f.posts, 1); assert.equal(f.records.length, 1)
  assert.equal([...f.journal.values()][0].state, 'ok')
  await assert.rejects(f.service.submitBooking(f.payload), /logged out/)
})

test('journal failure and shared account lock both stop booking before mutation', async () => {
  const f = fixture()
  const release = f.lock.acquire()
  assert.equal((await f.service.submitBooking(f.payload)).state, 'unknown')
  assert.equal(f.posts, 0)
  release()
  f.journal.set = () => { throw Error('disk full') }
  await assert.rejects(f.service.submitBooking(f.payload), /disk full/)
  assert.equal(f.posts, 0)
})

test('confirmed cancellation permits a fresh explicit booking, never returns deleted prior success', async () => {
  const f = fixture()
  const first = await f.service.submitBooking(f.payload)
  assert.equal(first.state, 'ok'); assert.equal(first.requestId, '12345')
  const repeated = await f.service.submitBooking(f.payload)
  assert.equal(repeated.ok, false); assert.equal(repeated.state, 'unknown')
  assert.equal(repeated.replayBlocked, true); assert.equal(f.posts, 1)
  assert.match(repeated.message, /本次未提交新申请/)
  f.records[0].cancellation = { state: 'unknown' }
  assert.equal((await f.service.submitBooking(f.payload)).replayBlocked, true)
  assert.equal(f.posts, 1)
  f.records[0].cancellation = { state: 'cancelled' }
  const next = await f.service.submitBooking(f.payload)
  assert.equal(next.ok, true); assert.equal(next.requestId, '12346')
  assert.equal(f.posts, 2); assert.equal(f.records.length, 2)
})
