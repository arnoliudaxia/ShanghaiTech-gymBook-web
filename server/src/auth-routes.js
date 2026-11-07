import { authRequired, createLoginLimiter, equalToken } from './browser-sessions.js'

export function trustedOrigins({ allowedOrigins, port = 8787, production = false } = {}) {
  const values = allowedOrigins == null ? (production ? [] : [5173, 8787, port].flatMap(p => [`http://localhost:${p}`, `http://127.0.0.1:${p}`])) : (Array.isArray(allowedOrigins) ? allowedOrigins : allowedOrigins.split(',').map(s => s.trim()).filter(Boolean))
  if (production && !values.length) throw new Error('ALLOWED_ORIGINS is required in production')
  return new Set(values.map(value => {
    const url = new URL(value)
    if (url.origin !== value || !['http:', 'https:'].includes(url.protocol) || (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) || (production && url.protocol !== 'https:')) throw new Error('ALLOWED_ORIGINS must contain complete trusted origins (HTTPS in production)')
    return value
  }))
}
export function installAuthRoutes(app, { sessions, createPersonalContext, origins, production = false, limiter = createLoginLimiter() }) {
  const reply = (res, s) => res.json({ ok: true, authenticated: Boolean(s.context), user: s.context ? { account: s.context.account } : null, csrfToken: s.csrfToken, sessionVersion: s.sessionVersion })
  function originAllowed(req) { return origins.has(req.get('origin')) }
  function safeRead(req, res, next) {
    // No Origin is normal for same-origin GET. Fetch Metadata blocks cross-site navigations too.
    if ((req.get('origin') && !originAllowed(req)) || ['cross-site', 'same-site'].includes(req.get('sec-fetch-site'))) return res.status(403).json({ ok: false, code: 'ORIGIN_REJECTED' })
    next()
  }
  function mutation(req, res, next) {
    if (!originAllowed(req) || !req.is('application/json') || (production && !req.secure)) return res.status(403).json({ ok: false, code: 'CSRF_REJECTED', message: '请求来源或格式无效' })
    const s = sessions.read(req)
    if (!s || !equalToken(req.get('x-csrf-token'), s.csrfToken)) return res.status(403).json({ ok: false, code: 'CSRF_REJECTED', message: '请刷新页面后重试' })
    req.browserSession = s
    next()
  }
  function personal(req, res, next) {
    if (production && !req.secure) return res.status(403).json({ ok: false, code: 'HTTPS_REQUIRED' })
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
    if (production && !req.secure) return res.status(403).json({ ok: false, code: 'HTTPS_REQUIRED' })
    reply(res, sessions.recover(req, res))
  })
  app.post('/api/auth/login', mutation, async (req, res) => {
    const s = req.browserSession
    const { username, password } = req.body || {}
    if (typeof username !== 'string' || !username.trim() || username.length > 256 || typeof password !== 'string' || !password || password.length > 4096) return res.status(400).json({ ok: false, message: '请输入有效账号和密码' })
    const finish = !s.loginPending && limiter.acquire(req.ip, username)
    if (!finish) return res.status(429).json({ ok: false, code: 'LOGIN_LIMITED', message: '登录过于频繁，请五分钟后重试' })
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
      reply(res, next)
    } catch {
      try { await context?.dispose?.() } catch {}
      finish(false)
      if (!s.active) return authRequired(res)
      res.status(502).json({ ok: false, code: 'LOGIN_FAILED', message: '登录失败，请检查账号密码或稍后重试' })
    } finally { s.loginPending = false }
  })
  app.post('/api/auth/logout', mutation, (req, res) => {
    sessions.revokeFamily(req.browserSession.family)
    reply(res, sessions.create(res))
  })
  return { mutation, personal, safeRead }
}
