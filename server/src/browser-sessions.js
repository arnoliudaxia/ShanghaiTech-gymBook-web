import { randomBytes, timingSafeEqual, createHash } from 'node:crypto'

const token = () => randomBytes(32).toString('base64url')
export const authRequired = (res) => res.status(401).json({ ok: false, code: 'AUTH_REQUIRED', message: '请先登录本站个人账号' })
export const equalToken = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))

export function createBrowserSessions({ now = Date.now, idleMs = 8 * 3600_000, absoluteMs = 30 * 24 * 3600_000, maxSessions = 500, maxTombstones = maxSessions * 4, secure = false, cookieName = 'gymbook_session', cookieMaxAgeMs = absoluteMs } = {}) {
  const sessions = new Map()
  // Tombstones carry no identity, CSRF token, context or successor id. A stale id
  // can only join an anonymous session to the same revocation family.
  const tombstones = new Map()
  function deactivate(session) {
    if (!session?.active) return
    session.active = false
    sessions.delete(session.id)
    const context = session.context
    session.context = null
    try { Promise.resolve(context?.dispose?.()).catch(() => {}) } catch {}
  }
  function forgetFamily(family) {
    // Never forget lineage while leaving a descendant authenticated/pending.
    family.revoked = true
    for (const s of sessions.values()) if (s.family === family) deactivate(s)
    for (const [id, f] of tombstones) if (f === family) tombstones.delete(id)
  }
  function revoke(session) {
    if (!session?.active) return
    deactivate(session)
    tombstones.set(session.id, session.family)
    while (tombstones.size > maxTombstones) forgetFamily(tombstones.values().next().value)
  }
  function revokeFamily(family) {
    family.revoked = true
    for (const s of [...sessions.values()]) if (s.family === family) revoke(s)
  }
  function sweep() {
    for (const s of sessions.values()) if (now() - s.touched >= idleMs || now() >= s.family.expires) revoke(s)
    for (const family of tombstones.values()) if (now() >= family.expires) forgetFamily(family)
  }
  function assertActive(s) {
    sweep()
    if (!s?.active || sessions.get(s.id) !== s) throw Object.assign(new Error('Session expired'), { code: 'AUTH_REQUIRED' })
  }
  function create(res, context = null, replacing = null, family = null) {
    sweep()
    if (replacing) {
      assertActive(replacing)
      family = replacing.family
      // A successful account switch fences every other auth/pending branch.
      for (const s of [...sessions.values()]) if (s.family === family) revoke(s)
      if (family.revoked) throw Object.assign(new Error('Lineage capacity reached'), { code: 'AUTH_REQUIRED' })
    }
    if (!family || family.revoked || now() >= family.expires) family = { expires: now() + absoluteMs, revoked: false }
    while (sessions.size >= maxSessions) {
      const disposable = [...sessions.values()].find(s => !s.context && !s.loginPending)
      if (!disposable) throw Object.assign(new Error('Session capacity reached'), { code: 'SESSION_CAPACITY' })
      revoke(disposable)
    }
    if (family.revoked) throw Object.assign(new Error('Lineage capacity reached'), { code: 'SESSION_CAPACITY' })
    const s = { id: token(), csrfToken: token(), sessionVersion: token(), family, active: true, created: now(), touched: now(), context, loginPending: false }
    sessions.set(s.id, s)
    // 持久 cookie：不写 maxAge 就是 session cookie，关浏览器即失效，会造成反复登录。
    res.cookie(cookieName, s.id, { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: cookieMaxAgeMs })
    return s
  }
  function cookieId(req) {
    const cookies = String(req.headers.cookie || '').split(';').map(x => x.trim().split('='))
    return cookies.find(([key]) => key === cookieName)?.[1]
  }
  function read(req) {
    sweep()
    const s = sessions.get(cookieId(req))
    if (s) s.touched = now()
    return s
  }
  function recover(req, res) {
    return read(req) || create(res, null, null, tombstones.get(cookieId(req)))
  }
  const timer = setInterval(sweep, Math.min(idleMs, 60_000)); timer.unref()
  return { create, read, recover, revoke, revokeFamily, assertActive, sweep, close() { clearInterval(timer); for (const s of sessions.values()) deactivate(s); tombstones.clear() } }
}

/** Bounded process-wide IP and normalized-account buckets, independent of browser cookies. */
export function createLoginLimiter({ now = Date.now, cooldownMs = 5 * 60_000, maxAttempts = 5, maxKeys = 10_000 } = {}) {
  const buckets = new Map()
  const keyOf = value => createHash('sha256').update(value).digest('hex')
  function acquire(ip, username) {
    for (const [key, b] of buckets) if (!b.busy && now() >= b.until) buckets.delete(key)
    const keys = [keyOf(`ip:${ip}`), keyOf(`user:${username.trim().normalize('NFKC').toLowerCase()}`)]
    if (keys.some(key => { const b = buckets.get(key); return b && (b.busy || b.blocked || b.attempts >= maxAttempts) }) || buckets.size + 2 > maxKeys) return null
    const entries = keys.map(key => {
      const b = buckets.get(key) || { attempts: 0, until: now() + cooldownMs, busy: false }
      b.attempts++; b.busy = true; buckets.set(key, b); return b
    })
    return (success) => { for (const [index, b] of entries.entries()) { b.busy = false; if (!success) { b.until = now() + cooldownMs; if (index === 1) b.blocked = true } } }
  }
  return { acquire }
}
