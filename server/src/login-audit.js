import { createHash } from 'node:crypto'

/**
 * 稳定且不可逆的账号指纹：用于在日志里区分不同账号，且无法还原明文。
 * 与限流桶同样做 trim + NFKC + 小写归一化，保证同一个账号始终得到同一个指纹。
 */
export function accountFingerprint(username) {
  if (typeof username !== 'string') return ''
  const normalized = username.trim().normalize('NFKC').toLowerCase()
  return normalized ? createHash('sha256').update(normalized).digest('hex').slice(0, 10) : ''
}

/**
 * 登录审计。只写白名单字段，绝不记录密码、Cookie、CSRF 令牌、
 * 请求体原文或上游错误消息（上游报错可能带出凭据和 URL）。
 */
export function createLoginAudit({ sink = line => console.log(line), now = Date.now, clock = () => new Date() } = {}) {
  /** 请求进入时调用，返回一次性收尾函数；重复调用只留第一条。 */
  function begin({ username, ip } = {}) {
    const startedAt = now()
    const account = accountFingerprint(username)
    const source = typeof ip === 'string' ? ip : ''
    let done = false
    return function finish(result, reason = '') {
      if (done) return
      done = true
      const entry = { event: 'auth.login', at: clock().toISOString(), result }
      if (reason) entry.reason = reason
      if (account) entry.account = account
      if (source) entry.ip = source
      const elapsed = Number(now()) - Number(startedAt)
      entry.ms = Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0
      try { sink(`[auth] ${JSON.stringify(entry)}`) } catch {}
    }
  }
  return { begin }
}
