/**
 * 预约（场馆借用申请）—— 半自动
 *
 * 流程（逆向自一次被拦截的真实提交，详见 docs/booking-api.md）：
 *   1. GET  AddRequestIframe.jsp  → 拿到当次表单的全部隐藏值 + 防重 token
 *   2. 覆盖业务字段（场馆类型/日期/时段/场地/人数/类别/责任人/电话/第三方）
 *   3. POST RequestOperation.jsp  → 提交
 *
 * 安全性约定：
 *   - 仅显式注入个人依赖后可提交；CLI 与无依赖的兼容导出 fail closed
 *   - 不做自动重试：提交无幂等性，重复 POST 会生成多张申请单
 */
import { SLOTS } from './oa.js'
import { decodeEntities, submissionPayload, followBookingResults, bookingOutcome } from './booking-response.js'
import { createHash } from 'node:crypto'
import { verifySubmissionRequest } from './oa-request.js'
import { bookingDatePolicy } from '../../shared/booking-date.mjs'
import { bookingFieldsError } from '../../shared/booking-fields.mjs'

const OA_BASE = 'https://oa.shanghaitech.edu.cn'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

export const FORM_URL =
  `${OA_BASE}/workflow/request/AddRequestIframe.jsp?workflowid=43364&nodeid=47012&isbill=1&formid=-248&requestid=-1`
export const SUBMIT_URL = `${OA_BASE}/workflow/request/RequestOperation.jsp`

/** 表单里「场馆类型」下拉的取值，与树接口的分类号不同源，别混用 */
export const VENUE_TYPES = { 羽毛球场: '4', 乒乓球: '5', 网球场: '6', 匹克球场: '11', 排球场: '12' }
/** 人员类别 */
export const PERSON_TYPES = { 学生: '0', 教职工: '1', 校外人员: '2' }
/** 有无第三方服务 */
export const THIRD_PARTY = { 有: '0', 无: '1' }

export class BookingError extends Error {}

// Reject aliases rather than letting Number()/URLSearchParams coerce them into
// a different wire value or journal key for the same OA slot.
function canonicalSlot(slot) {
  const numeric = typeof slot === 'number' || typeof slot === 'string' ? Number(slot) : NaN
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= SLOTS.length &&
      (typeof slot === 'number' || String(numeric) === slot)) return String(numeric)
  throw new BookingError(`非法时段（应为 1..${SLOTS.length} 的整数或规范整数字符串）`)
}

export function validateBookingFields(fields) {
  const message = bookingFieldsError(fields)
  if (message) throw new BookingError(message)
}

export function validateBookingDate(date, now = new Date()) {
  const policy = bookingDatePolicy(date, now)
  if (!policy.allowed) throw new BookingError(policy.message)
}

/* ------------------------------------------------------------ 本地预约记录
 * 本地记账仅为限额提示，不代表 OA 的实时校验结果。
 * 只有明确成功的响应才记账；历史树复核记录不构成成功证明。
 */
function unavailable() { throw new BookingError('请先通过网页个人登录；个人身份依赖未配置') }

const cstToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

export const listBookings = unavailable
export const quotaOf = unavailable
export const recordBooking = unavailable
export const markBookingCancellation = unavailable
export async function fetchFormFields() { unavailable() }
export async function prepareBooking(options) { buildPayload(options); unavailable() }
export async function submitBooking(payload) {
  validateBookingDate(payload?.field31901)
  validateBookingFields({ owner: payload?.field31888, phone: payload?.field31889, people: payload?.field31884 })
  canonicalSlot(payload?.field31902)
  unavailable()
}
export const verifyBooking = unavailable

export function createBookingService({ ensureSession, oaReadonlyFetch, transport, listBookings, recordBooking, markBookingCancellation,
  journal, lock, assertActive = () => {} } = {}) {
  if ([ensureSession, oaReadonlyFetch, transport, listBookings, recordBooking, markBookingCancellation, lock?.acquire, journal?.get, journal?.set].some(fn => typeof fn !== 'function')) unavailable()


/** 今天该场馆类型是否已经成功约过（OA 的限额口径：场馆类型 × 申请人 × 当天申请） */
function quotaOf(venueType) {
  const today = cstToday()
  const hit = listBookings().filter((b) => b.venueType === venueType && b.applyDate === today && b.cancellation?.state !== 'cancelled')
  return { used: hit.length > 0, today, bookings: hit }
}



const chineseNow = () =>
  new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date())
    .replace(/\//g, '-')

/** 时段 id（1..11）→ { start: '11:00', end: '12:00' } */
function slotTimesInternal(slot) {
  const label = SLOTS[Number(canonicalSlot(slot)) - 1]
  const [start, end] = label.split('-')
  return { start, end }
}

/* --------------------------------------------------------------- HTML 解析 */
const decode = decodeEntities

/** 把表单里所有 input 的 name→value 抽出来（含 hidden），保留原始顺序无关 */
function parseInputs(html) {
  const out = {}
  const re = /<input\b([^>]*)>/gi
  let m
  while ((m = re.exec(html))) {
    const attrs = m[1]
    const name = /\bname\s*=\s*"([^"]*)"/i.exec(attrs)?.[1]
    if (!name) continue
    const type = /\btype\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? 'text'
    const value = /\bvalue\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? ''
    if (type === 'checkbox' || type === 'radio') {
      if (/\bchecked\b/i.test(attrs)) out[name] = decode(value)
      else if (!(name in out)) out[name] = ''
    } else {
      out[name] = decode(value)
    }
  }
  return out
}

async function oaFetch(url, cookie, init = {}) {
  return transport(url, {
    ...init,
    headers: {
      'user-agent': UA,
      accept: '*/*',
      cookie: `shkjdx_session=${cookie}`,
      ...(init.headers ?? {}),
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(30000),
  })
}

/** 取一份空白表单的原始字段（每次调用都会生成新的防重 token） */
async function fetchFormFields() {
  assertActive()
  const { res, text, cookie } = await oaReadonlyFetch(FORM_URL)
  if (res.status !== 200) throw new BookingError(`取表单失败：HTTP ${res.status}`)
  if (!text.includes('RequestOperation.jsp')) throw new BookingError('取表单失败：返回内容不是预约表单')

  const fields = parseInputs(text)
  const tokenKey = Object.keys(fields).find((k) => k.endsWith('_addrequest_submit_token'))
  if (!tokenKey) throw new BookingError('取表单失败：未找到防重 token')
  if (!fields.field31876) throw new BookingError('取表单失败：未取到申请人 userid')

  const names = [...text.matchAll(/<span[^>]*>([^<]{1,20})<\/span>/g)].map((x) => x[1])
  return { fields, tokenKey, cookie, sampleLabels: names.slice(0, 3) }
}

/**
 * 拼装提交 payload
 * @param {object} o
 * @param {string} o.venue      场馆类型，如 '网球场'
 * @param {string} o.date       使用日期 YYYY-MM-DD
 * @param {number} o.slot       时段 1..11
 * @param {string} o.siteId     场地树节点 id，如 '63_25'
 * @param {number} [o.people]   参加人数
 * @param {string} [o.personType] 人员类别
 * @param {string} [o.owner]    现场责任人
 * @param {string} [o.phone]    联系电话
 * @param {string} [o.thirdParty] 有无第三方服务
 */
function buildPayloadInternal(o, now = new Date()) {
  const venueType = VENUE_TYPES[o.venue] ?? (o.venue ? null : null)
  if (!venueType) throw new BookingError(`未知场馆类型：${o.venue}（可选 ${Object.keys(VENUE_TYPES).join('/')}）`)
  validateBookingDate(o.date, now)
  if (!o.siteId) throw new BookingError('缺少场地树节点 id（siteId）')
  validateBookingFields(o)

  const { start, end } = slotTimesInternal(o.slot)
  return {
    field32340: venueType,
    field31901: o.date,
    field31902: canonicalSlot(o.slot),
    field31883: o.siteId,
    field31884: String(o.people ?? 1),
    field31885: PERSON_TYPES[o.personType ?? '学生'] ?? '0',
    field31888: o.owner.trim(),
    field31889: o.phone.trim(),
    field31892: THIRD_PARTY[o.thirdParty ?? '无'] ?? '1',
    field31904: start,
    field31905: end,
  }
}

/**
 * 准备一次预约：返回可直接展示的提交方案（默认不提交）
 * @returns {{ payload: Record<string,string>, submitUrl: string, overrides: object }}
 */
async function prepareBooking(o) {
  // Reject locally before authentication or fetching a fresh OA form/token.
  const overrides = buildPayloadInternal(o)
  const { fields } = await fetchFormFields()
  const payload = submissionPayload(fields, { ...overrides, field31878: chineseNow() })
  return { payload, overrides, submitUrl: SUBMIT_URL, tokenKey: Object.keys(fields).find((k) => k.endsWith('_addrequest_submit_token')) }
}

/** 真正提交一次（无重试！），之后仅允许有界的只读结果页 GET。 */
async function submitOnce(payload) {
  // Validate the actual wire payload, not caller metadata or a previous prepare.
  const outgoing = { ...submissionPayload(payload), field31902: canonicalSlot(payload?.field31902) }
  validateBookingDate(outgoing.field31901)
  validateBookingFields({ owner: outgoing.field31888, phone: outgoing.field31889, people: outgoing.field31884 })
  const cookie = await ensureSession()
  // Authentication may cross midnight: recheck immediately before the only POST.
  validateBookingDate(outgoing.field31901)
  // Personal raw diagnostics are deliberately disabled.
  const response = (url, { res, text }) => ({
    status: res.status, headers: Object.fromEntries(res.headers),
    location: res.headers.get('location') ?? '', url: res.url || url, text,
  })
  assertActive()
  const initial = response(SUBMIT_URL, await oaFetch(SUBMIT_URL, cookie, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', referer: FORM_URL },
    body: new URLSearchParams(outgoing).toString(),
  }))
  let parsed = await followBookingResults(initial,
    async (url) => response(url, await oaFetch(url, cookie, { method: 'GET' })))
  parsed = await verifySubmissionRequest(parsed,
    async (url) => {
      const r = response(url, await oaFetch(url, cookie, { method: 'GET' }))
      return r
    }, outgoing)
  const verified = null // Tree availability is not submission evidence.
  return {
    // These refer to the original POST, never overwritten by a result-page GET.
    status: initial.status,
    location: initial.location,
    finalUrl: parsed.finalUrl,
    ...bookingOutcome(parsed, verified),
  }
}

async function submitBooking(payload) {
  assertActive()
  const outgoing = { ...submissionPayload(payload), field31902: canonicalSlot(payload?.field31902) }
  validateBookingDate(outgoing.field31901)
  validateBookingFields({ owner: outgoing.field31888, phone: outgoing.field31889, people: outgoing.field31884 })
  // Tokens and account/session secrets are intentionally not part of this key.
  // Stable target only: changing contact/people/token must not bypass unknown.
  // A prior success permits a new explicit attempt only after its exact OA
  // requestId is locally recorded as confirmed cancelled.
  const businessKeys = ['field31876', 'field32340', 'field31901', 'field31902', 'field31883']
  const normalized = Object.fromEntries(businessKeys.map(k => [k, String(outgoing[k] ?? '').trim().normalize('NFKC')]))
  const key = 'booking:' + createHash('sha256').update(JSON.stringify(normalized)).digest('hex')
  const release = lock.acquire()
  if (!release) return { ok: false, state: 'unknown', replayBlocked: true, message: '同账号操作进行中，请稍后核查' }
  try {
    const prior = await journal.get(key)
    if (prior?.state === 'ok') {
      const cancelled = prior.requestId && listBookings().some(row => String(row.requestId) === String(prior.requestId) && row.cancellation?.state === 'cancelled')
      if (!cancelled) return { ok: false, state: 'unknown', requestId: prior.requestId, replayBlocked: true,
        message: `该目标已有已确认提交的申请${prior.requestId ? '（' + prior.requestId + '）' : ''}；本次未提交新申请，请到 OA 核查` }
    } else if (prior && !['failed', 'rejected'].includes(prior.state)) return { ...prior, ok: false, replayBlocked: true }
    // Check all persistence before any mutation. Never replay after an ambiguous POST.
    await journal.set(key, { ok: false, state: 'unknown', message: '提交结果未知，请到 OA 核查，勿重复提交' })
    let result
    try { result = await submitOnce(outgoing) }
    catch { result = { ok: false, state: 'unknown', message: '提交结果未知，请到 OA 核查，勿重复提交' } }
    if (result.ok) await recordBooking({ venueType: outgoing.field32340, date: outgoing.field31901, slot: outgoing.field31902,
      siteId: outgoing.field31883, requestId: result.requestId })
    await journal.set(key, result)
    return result
  } finally { release() }
}
return { fetchFormFields, prepareBooking, submitBooking, quotaOf, listBookings, recordBooking, markBookingCancellation, parseInputs, buildPayloadInternal, slotTimesInternal }
}
const pureService = createBookingService({ ensureSession: unavailable, oaReadonlyFetch: unavailable, transport: unavailable,
  listBookings: unavailable, recordBooking: unavailable, markBookingCancellation: unavailable,
  lock: { acquire: unavailable }, journal: { get: unavailable, set: unavailable } })

// Pure helpers remain importable without identity, disk access, or environment loading.
export function parseFormInputs(html) { return pureService.parseInputs(html) }
export function buildPayload(o, now) { return pureService.buildPayloadInternal(o, now) }
export function slotTimes(slot) { return pureService.slotTimesInternal(slot) }
