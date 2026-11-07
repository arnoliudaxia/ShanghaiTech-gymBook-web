import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { bookingDatePolicy } from '../../shared/booking-date.mjs'
import { isPast, nowInShanghai } from '../../web/src/time.js'

// 真实 OA 写操作：普通 npm test 永远跳过，必须显式开启。
// RUN_LIVE_BOOKING_E2E=1 BOOKING_E2E_OWNER=... BOOKING_E2E_PHONE=... \
//   node --test server/test/live-booking-cancel.e2e.test.js
// 也可通过 BOOKING_E2E_CONTACT_FILE 指定不入库的 {owner, phone} JSON。
const enabled = process.env.RUN_LIVE_BOOKING_E2E === '1'

test('live OA: book any available table-tennis court, then retract and delete it', { skip: !enabled, timeout: 180_000 }, async (t) => {
  const base = process.env.BOOKING_E2E_BASE_URL || 'http://localhost:8787'
  let contact = { owner: process.env.BOOKING_E2E_OWNER || process.env.BOOK_OWNER, phone: process.env.BOOKING_E2E_PHONE || process.env.BOOK_PHONE }
  if (process.env.BOOKING_E2E_CONTACT_FILE) contact = JSON.parse(fs.readFileSync(process.env.BOOKING_E2E_CONTACT_FILE, 'utf8'))
  assert.ok(contact.owner?.trim() && contact.phone?.trim(), '真实测试须配置责任人和联系电话')

  async function request(path, options = {}) {
    const response = await fetch(`${base}${path}`, {
      ...options,
      headers: { origin: base, ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers },
      signal: AbortSignal.timeout(60_000),
    })
    const body = await response.json()
    return { status: response.status, body }
  }

  const quota = await request('/api/booking/quota')
  assert.equal(quota.status, 200, '无法读取乒乓球限额')
  assert.equal(quota.body.quota?.['乒乓球']?.used, false, '今日乒乓球限额已使用，不创建测试申请')
  const snapshot = await request('/api/availability')
  const data = snapshot.body.data
  assert.ok(data, '没有可用场馆快照')
  const venue = data.venues.find(item => /乒乓/.test(item.name))
  assert.ok(venue, '快照没有乒乓球场')
  const candidates = data.dates.flatMap(date => data.slots.map((slot, index) => ({ date, slot, slotNumber: index + 1 })))
    .filter(item => bookingDatePolicy(item.date).allowed && !isPast(item.date, item.slot, nowInShanghai()) && venue.availability?.[item.date]?.[item.slot]?.length)
  const chosen = candidates[0]
  assert.ok(chosen, '没有当前开放且可约的乒乓球时段')
  const court = venue.availability[chosen.date][chosen.slot][0]
  const siteId = venue.courtIds?.[court]
  assert.ok(siteId, '可约场地缺少 OA siteId')
  t.diagnostic(`仅提交一次：${chosen.date} ${chosen.slot} ${court}`)

  // 不使用重试中间件：提交结果未知时立即失败并保留人工核查提示。
  const submitted = await request('/api/booking/submit', { method: 'POST', body: JSON.stringify({
    venue: '乒乓球', date: chosen.date, slotLabel: chosen.slot, slot: chosen.slotNumber,
    siteId, siteName: court, venueId: venue.id, people: 1, personType: '学生', thirdParty: '无',
    owner: contact.owner, phone: contact.phone,
  }) })
  assert.equal(submitted.body.state, 'ok', submitted.body.message || '申请提交失败或结果未知；请先在 OA 人工核对')
  assert.equal(submitted.body.ok, true)
  const requestId = String(submitted.body.requestId)
  assert.match(requestId, /^[1-9]\d*$/, '提交成功但未返回申请号')
  t.diagnostic(`OA 已确认申请存在：${requestId}`)

  async function findOwnPending() {
    const result = await request('/api/applications')
    assert.equal(result.status, 200, '无法读取本人申请列表')
    return result.body.applications.find(item => String(item.requestId) === requestId)
  }
  const pending = await findOwnPending()
  assert.ok(pending, '已创建申请不在本人待审核列表中')
  assert.equal(pending.status, 'pending')
  assert.equal(pending.canCancel, true, 'OA 申请存在性尚未核实，不执行撤销')
  assert.ok(pending.title?.startsWith('学生和教工场馆借用申请-'))

  async function cancelOnce() {
    return request(`/api/applications/${encodeURIComponent(pending.id)}/cancel`, {
      method: 'POST', body: JSON.stringify({ confirm: true }),
    })
  }
  let cancelled = await cancelOnce()
  // 只允许续跑“已收回但从未发出 delete”的阶段；绝不重试未知删除。
  if (cancelled.body.state === 'unknown' && cancelled.body.stage === 'editable-form') {
    t.diagnostic('收回后尚未出现删除表单；按安全续删路径仅重试一次')
    await new Promise(resolve => setTimeout(resolve, 1500))
    cancelled = await cancelOnce()
  }
  assert.equal(cancelled.body.state, 'cancelled', `撤销未完成：${cancelled.body.stage || ''} ${cancelled.body.message || ''}`)
  assert.equal(cancelled.body.ok, true)
  t.diagnostic(`OA 已确认删除：${requestId}；不再执行任何撤销或提交`)
  assert.equal(await findOwnPending(), undefined, '删除后申请仍出现在本人待审核列表')
})
