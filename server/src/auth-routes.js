import { authRequired, createLoginLimiter, equalToken } from './browser-sessions.js'
import { createLoginAudit } from './login-audit.js'
import { createDevAutoLogin } from './dev-auto-login.js'

export function trustedOrigins({ allowedOrigins, port = 8787, production = false } = {}) {
  const values = allowedOrigins == null ? (production ? [] : [5173, 8787, port].flatMap(p => [`http://localhost:${p}`, `http://127.0.0.1:${p}`])) : (Array.isArray(allowedOrigins) ? allowedOrigins : allowedOrigins.split(',').map(s => s.trim()).filter(Boolean))
  if (production && !values.length) throw new Error('ALLOWED_ORIGINS is required in production')
  return new Set(values.map(value => {
    const url = new URL(value)
    if (url.origin !== value || !['http:', 'https:'].includes(url.protocol) || (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) || (production && url.protocol !== 'https:')) throw new Error('ALLOWED_ORIGINS must contain complete trusted origins (HTTPS in production)')
    return value
  }))
}
export function installAuthRoutes(app, { sessions, createPersonalContext, origins, limiter = createLoginLimiter(), audit = createLoginAudit(), devAutoLogin }) {
  const dev = devAutoLogin || createDevAutoLogin()
  const reply = (res, s) => res.json({ ok: true, authenticated: Boolean(s.context), user: s.context ? { account: s.context.account } : null, csrfToken: s.csrfToken, sessionVersion: s.sessionVersion })
  function originAllowed(req) { return origins.has(req.get('origin')) }
  function safeRead(req, res, next) {
    // No Origin is normal for same-origin GET. Fetch Metadata blocks cross-site navigations too.
    if ((req.get('origin') && !originAllowed(req)) || ['cross-site', 'same-site'].includes(req.get('sec-fetch-site'))) return res.status(403).json({ ok: false, code: 'ORIGIN_REJECTED' })
    next()
  }
  function mutation(req, res, next) {
    if (!originAllowed(req) || !req.is('application/json')) return res.status(403).json({ ok: false, code: 'CSRF_REJECTED', message: '请求来源或格式无效' })
    const s = sessions.read(req)
    if (!s || !equalToken(req.get('x-csrf-token'), s.csrfToken)) return res.status(403).json({ ok: false, code: 'CSRF_REJECTED', message: '请刷新页面后重试' })
    req.browserSession = s
    next()
  }
  function personal(req, res, next) {
    const s = req.browserSession || sessions.read(req)
    if (!s?.context) return authRequired(res)
    try { sessions.assertActive(s) } catch { return authRequired(res) }
    res.set('X-Session-Version', s.sessionVersion)
    if (!equalToken(req.get('x-session-version'), s.sessionVersion)) return res.status(409).json({ ok: false, code: 'IDENTITY_CHANGED', message: '登录身份已变化，请刷新个人页面后重试' })
    req.browserSession = s
    req.personalContext = s.context
    next()
  }
  app.get('/api/auth/session', safeRead, (req, res) => {
    reply(res, sessions.recover(req, res))
  })
  /**
   * 一次登录尝试的共享实现：手动登录与开发期自动登录都必须走这里，
   * 保证会话轮换、CSRF、限流与审计行为完全一致，自动登录不是旁路。
   */
  async function attemptLogin(req, res, { username, password, auditSuccessAs = 'success' }) {
    const s = req.browserSession
    // 审计只取账号做指纹，密码、Cookie、请求体原文都不进日志。
    const auditLogin = audit.begin({ username: typeof username === 'string' ? username : '', ip: req.ip })
    if (typeof username !== 'string' || !username.trim() || username.length > 256 || typeof password !== 'string' || !password || password.length > 4096) {
      auditLogin('invalid_request')
      return res.status(400).json({ ok: false, message: '请输入有效账号和密码' })
    }
    const finish = !s.loginPending && limiter.acquire(req.ip, username)
    if (!finish) {
      auditLogin('rate_limited')
      return res.status(429).json({ ok: false, code: 'LOGIN_LIMITED', message: '登录过于频繁，请五分钟后重试' })
    }
    s.loginPending = true
    let context
    let guardTarget = s
    try {
      context = await createPersonalContext({ username: username.trim(), password, assertActive: () => sessions.assertActive(guardTarget) })
      sessions.assertActive(s)
      if (typeof context?.account !== 'string' || !context.account) throw new Error('Invalid account')
      // The context guard must survive rotation, but not logout/replacement.
      const next = sessions.create(res, context, s)
      guardTarget = next
      finish(true)
      auditLogin(auditSuccessAs)
      reply(res, next)
    } catch (err) {
      try { await context?.dispose?.() } catch {}
      finish(false)
      if (!s.active) {
        auditLogin('session_revoked')
        return authRequired(res)
      }
      if (err?.code === 'CAPTCHA_REQUIRED') {
        auditLogin('captcha_required')
        return res.status(409).json({
          ok: false,
          code: 'CAPTCHA_REQUIRED',
          message: '统一认证要求验证码。请先在统一认证页面手动登录并完成验证码，然后返回这里重试。',
        })
      }
      // 上游错误消息可能带凭据或 URL，只记稳定分类码。
      auditLogin('failed', typeof err?.code === 'string' ? err.code : err?.name || 'error')
      res.status(502).json({ ok: false, code: 'LOGIN_FAILED', message: '登录失败，请检查账号密码或稍后重试' })
    } finally { s.loginPending = false }
  }
  app.post('/api/auth/login', mutation, (req, res) => {
    const { username, password } = req.body || {}
    return attemptLogin(req, res, { username, password })
  })
  // 开发期自动登录：只在非生产且已配置环境变量账号时存在，生产下等同于不存在的路由。
  // 复用 mutation 中间件，仍然校验 Origin 与 CSRF，不是凭空授予身份的旁路。
  app.post('/api/auth/dev-login', mutation, (req, res) => {
    if (!dev.available) return res.status(404).json({ ok: false, code: 'NOT_FOUND' })
    const credentials = dev.credentials()
    if (!credentials) return res.status(404).json({ ok: false, code: 'NOT_FOUND' })
    return attemptLogin(req, res, { ...credentials, auditSuccessAs: 'dev_auto' })
  })

  app.post('/api/auth/logout', mutation, (req, res) => {
    sessions.revokeFamily(req.browserSession.family)
    reply(res, sessions.create(res))
  })
  return { mutation, personal, safeRead }
}
