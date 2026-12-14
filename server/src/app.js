import express from 'express'
import { createBrowserSessions, authRequired } from './browser-sessions.js'
import { installAuthRoutes, trustedOrigins } from './auth-routes.js'
import { createDevAutoLogin } from './dev-auto-login.js'
import { installApplicationsRoutes } from './applications-api.js'
import { availabilityDto, scheduleDto } from './public-dto.js'
import { bookingDatePolicy } from '../../shared/booking-date.mjs'
import { bookingFieldsError } from '../../shared/booking-fields.mjs'

const VENUE_TYPES = { 羽毛球场: '4', 乒乓球: '5', 网球场: '6', 匹克球场: '11', 排球场: '12' }
const PERSON_TYPES = { 学生: '0', 教职工: '1', 校外人员: '2' }
const THIRD_PARTY = { 有: '0', 无: '1' }
const slotLabel = slot => { const h = 10 + Number(slot); return `${String(h).padStart(2, '0')}:00-${String(h + 1).padStart(2, '0')}:00` }

/** Pure HTTP factory: no env, collector startup, disk credentials or global booking singleton. */
export function createApp({ collector, createPersonalContext, production = false, port = 8787, allowedOrigins, trustProxy = false, sessionOptions = {}, audit, devAutoLogin, staticDir } = {}) {
  if (!collector?.snapshot || typeof createPersonalContext !== 'function') throw new Error('collector and createPersonalContext are required')
  const app = express()
  app.disable('x-powered-by')
  // 撤销申请是高危操作（会 DELETE 掉 OA 流程）：不允许任何第三方页面把它嵌进 iframe 诱导点击。
  // 只声明这一条指令，不影响本站脚本、样式或接口来源；其余三项阻止 MIME 嗅探与 Referer 泄露。
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Content-Security-Policy': "frame-ancestors 'none'",
    })
    next()
  })
  app.set('trust proxy', trustProxy)
  const origins = trustedOrigins({ allowedOrigins, port, production })
  // HTTPS deployments must never accidentally issue an insecure cookie in dev mode.
  const secure = production || [...origins].some(origin => origin.startsWith('https:'))
  const sessions = createBrowserSessions({ ...sessionOptions, secure })
  app.locals.browserSessions = sessions
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
  app.use(express.json({ limit: '16kb', strict: true }))
  // 开发期自动登录默认关闭：只有调用方显式传入 devAutoLogin 才启用，
  // 绝不在此处自动读取 process.env，避免测试与生产被意外开启。
  const auth = installAuthRoutes(app, { sessions, createPersonalContext, origins, audit, devAutoLogin })
  const schedule = () => scheduleDto(collector.scheduleOf?.() || [])
  app.get('/api/health', (_req, res) => res.json({ ok: true, status: availabilityDto(collector.snapshot()).status }))
  app.get('/api/availability', (_req, res) => {
    const dto = availabilityDto(collector.snapshot(), collector.scheduleOf?.() || [])
    res.status(dto.data ? 200 : 202).json(dto)
  })
  app.get('/api/schedule', (_req, res) => res.json({ file: 'cron.txt', rules: schedule() }))
  // Authenticate even unknown personal paths, before parsing business dependencies.
  for (const prefix of ['/api/booking', '/api/applications']) {
    app.use(prefix, auth.safeRead, auth.personal, (req, res, next) => ['GET', 'HEAD'].includes(req.method) ? next() : auth.mutation(req, res, next))
  }
  installApplicationsRoutes(app, { resolveDependencies: req => ({
    ...req.personalContext,
    assertActive: () => sessions.assertActive(req.browserSession),
  }) })
  app.get('/api/booking/meta', (_req, res) => res.json({ venueTypes: VENUE_TYPES, personTypes: PERSON_TYPES, thirdParty: THIRD_PARTY, defaults: { owner: '', phone: '', people: 1, personType: '学生', thirdParty: '无' } }))
  app.get('/api/booking/quota', (req, res, next) => {
    try {
      const b = req.personalContext.booking
      res.json({ ok: true, quota: Object.fromEntries(Object.entries(VENUE_TYPES).map(([name, code]) => [name, b.quotaOf(code)])), bookings: b.listBookings().slice(-10) })
    } catch (err) { next(err) }
  })
  function validate(body) {
    const date = bookingDatePolicy(body.date)
    const message = !date.allowed ? date.message : bookingFieldsError(body)
    if (message) throw Object.assign(new Error(message), { publicValidation: true })
  }
  function failure(err, req, res, submitting = false) {
    try { sessions.assertActive(req.browserSession) } catch { return authRequired(res) }
    if (err.code === 'AUTH_REQUIRED') return authRequired(res)
    const invalid = err.publicValidation || err.constructor?.name === 'BookingError'
    res.status(invalid ? 400 : 502).json({ ok: false, ...(submitting ? { state: invalid ? 'rejected' : 'unknown' } : {}), code: invalid ? 'VALIDATION_ERROR' : 'UPSTREAM_ERROR', message: invalid ? err.message : submitting ? '无法确认提交结果，请到 OA「我的请求」核实，请勿直接重复提交' : '上游服务暂时不可用，请稍后重试' })
  }
  app.post('/api/booking/prepare', async (req, res) => {
    try {
      const body = req.body || {}; validate(body)
      const b = req.personalContext.booking
      const plan = await b.prepareBooking(body)
      sessions.assertActive(req.browserSession)
      // 按快照场馆 id 匹配（前端传 venueId）。不能用 body.venue：它是 OA 场馆类型名
      // （羽毛球场 / 乒乓球），而快照里存的是展示名（室内羽毛球场 / 室内乒乓球场），
      // 按名字比较会让这两个场馆永远匹配不到，conflict 恒为 null。
      const venue = collector.snapshot().data?.venues?.find(v => String(v.id) === String(body.venueId))
      const courts = venue?.availability?.[body.date]?.[slotLabel(body.slot)] ?? null
      // Explicit safe form fields only; never expose hidden OA tokens or the submission payload.
      const safeFields = ['field32340', 'field31901', 'field31902', 'field31883', 'field31884', 'field31885', 'field31888', 'field31889', 'field31892', 'field31904', 'field31905']
      res.json({ ok: true, quota: b.quotaOf(plan.overrides.field32340), preview: { venue: body.venue, date: body.date, slot: body.slot, siteId: body.siteId, fields: Object.fromEntries(safeFields.filter(k => k in plan.overrides).map(k => [k, plan.overrides[k]])) }, conflict: courts ? { available: courts, ok: courts.length > 0 } : { available: null, ok: null } })
    } catch (err) { failure(err, req, res) }
  })
  app.post('/api/booking/submit', async (req, res) => {
    try {
      const body = req.body || {}; validate(body)
      const b = req.personalContext.booking
      const known = b.quotaOf(VENUE_TYPES[body.venue] || '')
      if (known.used && !body.force) return res.status(409).json({ ok: false, state: 'quota-used', message: `今天已经约过${body.venue}，每个场馆类型每天只能成功预约 1 次`, quota: known })
      const plan = await b.prepareBooking(body)
      sessions.assertActive(req.browserSession)
      const result = await b.submitBooking(plan.payload, { venueId: body.venueId, cat: plan.overrides.field32340, date: plan.overrides.field31901, slot: plan.overrides.field31902, siteName: body.siteName })
      // An already-sent mutation must still be recorded even if logout raced its response.
      if (result.state === 'ok' && result.ok) await b.recordBooking({ requestId: result.requestId, venueType: plan.overrides.field32340, venue: body.venue, date: plan.overrides.field31901, slot: plan.overrides.field31902, slotLabel: body.slotLabel, siteName: body.siteName, siteId: plan.overrides.field31883 })
      sessions.assertActive(req.browserSession)
      res.status(result.state === 'unknown' ? 202 : result.ok ? 200 : 502).json({ ok: result.ok, state: result.state, status: result.status, verified: result.verified, message: result.message, requestId: /^\d+$/.test(result.requestId ?? '') ? result.requestId : undefined })
    } catch (err) { failure(err, req, res, true) }
  })
  app.use('/api', (_req, res) => res.status(404).json({ ok: false, code: 'NOT_FOUND' }))
  if (staticDir) {
    app.use(express.static(staticDir))
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => res.sendFile('index.html', { root: staticDir }))
  }
  app.use((err, _req, res, _next) => res.status(err.code === 'SESSION_CAPACITY' ? 503 : err.type === 'entity.too.large' ? 413 : err.type === 'entity.parse.failed' ? 400 : 500).json({ ok: false, code: err.code === 'SESSION_CAPACITY' ? 'SESSION_CAPACITY' : 'REQUEST_ERROR', message: err.code === 'SESSION_CAPACITY' ? '当前会话已满，请稍后重试' : '请求无法处理' }))
  return app
}
